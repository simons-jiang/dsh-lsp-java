/**
 * Maven sources jar 的只读查找。
 *
 * 不依赖 unzip：直接读 ZIP 中央目录，只解压命中的那一个条目。
 * 查找按 jar 的 mtime 新→旧，默认预算由 `sourceJarBudget` 控制。
 */

import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { logInfo } from '../log.mjs'

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
const JAR_CACHE_TTL_MS = 60_000

let jarListCache

/** 递归列出 `*-sources.jar`，按 mtime 新→旧。 */
export function listSourceJars(repository) {
  if (repository === '') return []
  const now = Date.now()
  if (jarListCache !== undefined && jarListCache.repository === repository && now - jarListCache.at < JAR_CACHE_TTL_MS) {
    return jarListCache.jars
  }
  const jars = []
  function walk(directory) {
    let entries
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) {
        walk(absolute)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith('-sources.jar')) continue
      try {
        jars.push({ path: absolute, mtimeMs: statSync(absolute).mtimeMs })
      } catch {
        // 读不到 mtime 的 jar 跳过。
      }
    }
  }
  walk(repository)
  jars.sort((left, right) => right.mtimeMs - left.mtimeMs)
  jarListCache = { repository, at: now, jars }
  return jars
}

/** 读 ZIP 中央目录并返回指定条目的文本；没有返回 undefined。 */
export function readZipEntry(jarPath, entryName) {
  let fd
  try {
    fd = openSync(jarPath, 'r')
    const size = statSync(jarPath).size
    const tailLength = Math.min(size, 66000)
    const tail = Buffer.alloc(tailLength)
    readSync(fd, tail, 0, tailLength, size - tailLength)
    let eocd = -1
    for (let index = tail.length - 22; index >= 0; index -= 1) {
      if (tail.readUInt32LE(index) === EOCD_SIGNATURE) {
        eocd = index
        break
      }
    }
    if (eocd < 0) return undefined
    const count = tail.readUInt16LE(eocd + 10)
    const directorySize = tail.readUInt32LE(eocd + 12)
    const directoryOffset = tail.readUInt32LE(eocd + 16)
    if (directorySize === 0 || directoryOffset + directorySize > size) return undefined
    const directory = Buffer.alloc(directorySize)
    readSync(fd, directory, 0, directorySize, directoryOffset)

    let at = 0
    for (let index = 0; index < count; index += 1) {
      if (at + 46 > directory.length || directory.readUInt32LE(at) !== CENTRAL_SIGNATURE) return undefined
      const method = directory.readUInt16LE(at + 10)
      const compressedSize = directory.readUInt32LE(at + 20)
      const uncompressedSize = directory.readUInt32LE(at + 24)
      const nameLength = directory.readUInt16LE(at + 28)
      const extraLength = directory.readUInt16LE(at + 30)
      const commentLength = directory.readUInt16LE(at + 32)
      const localOffset = directory.readUInt32LE(at + 42)
      const name = directory.toString('utf8', at + 46, at + 46 + nameLength)
      at += 46 + nameLength + extraLength + commentLength
      if (name !== entryName) continue

      const localHeader = Buffer.alloc(30)
      readSync(fd, localHeader, 0, 30, localOffset)
      if (localHeader.readUInt32LE(0) !== LOCAL_SIGNATURE) return undefined
      const localNameLength = localHeader.readUInt16LE(26)
      const localExtraLength = localHeader.readUInt16LE(28)
      const dataStart = localOffset + 30 + localNameLength + localExtraLength
      const dataSize = compressedSize > 0 ? compressedSize : uncompressedSize
      if (dataSize === 0 || dataStart + dataSize > size) return undefined
      const data = Buffer.alloc(dataSize)
      readSync(fd, data, 0, dataSize, dataStart)
      if (method === 0) return data.toString('utf8')
      if (method === 8) return inflateRawSync(data).toString('utf8')
      return undefined
    }
    return undefined
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // 忽略关闭失败。
      }
    }
  }
}

const lookupCache = new Map()

/** FQN 对应的候选源码条目：从完整路径逐段回退，兼容嵌套类型。 */
export function entryCandidates(fqn) {
  const segments = String(fqn).split('.').filter((segment) => segment !== '')
  const result = []
  for (let end = segments.length; end >= 2; end -= 1) {
    result.push(`${segments.slice(0, end).join('/')}.java`)
    if (result.length >= 4) break
  }
  return result
}

/**
 * 在 sources jar 里找源码。
 *
 * @param {string} repository
 * @param {string} fqn
 * @param {number} budget - 最多检查多少个 jar。
 * @returns {{ jar: string, entry: string, text: string }|undefined}
 */
export function findSourceEntry(repository, fqn, budget) {
  if (repository === '') return undefined
  const candidates = entryCandidates(fqn)
  for (const entry of candidates) {
    const cached = lookupCache.get(`${repository}|${entry}`)
    if (cached !== undefined) return cached
  }
  const jars = listSourceJars(repository)
  const limit = Math.min(jars.length, budget)
  for (let index = 0; index < limit; index += 1) {
    for (const entry of candidates) {
      const text = readZipEntry(jars[index].path, entry)
      if (text === undefined) continue
      const found = { jar: jars[index].path, entry, text }
      lookupCache.set(`${repository}|${entry}`, found)
      logInfo(`source jar hit: ${fqn} -> ${jars[index].path.split('/').pop()}!${entry}`)
      return found
    }
  }
  return undefined
}

/**
 * 把外部源码镜像到索引目录，供定义位置使用。
 *
 * @returns {string} 绝对路径。
 */
export function extractSourceFile(indexDir, jarPath, entry, text) {
  const hash = createHash('sha1').update(jarPath, 'utf8').digest('hex').slice(0, 16)
  const safeEntry = entry.split('/').filter((segment) => segment !== '' && segment !== '.' && segment !== '..').join('/')
  const target = join(indexDir, 'jar-sources', hash, safeEntry)
  if (existsSync(target) && statSync(target).size === Buffer.byteLength(text, 'utf8')) return target
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, text, 'utf8')
  return target
}

/** 清空模块级缓存（测试用）。 */
export function resetSourceJarCaches() {
  jarListCache = undefined
  lookupCache.clear()
}
