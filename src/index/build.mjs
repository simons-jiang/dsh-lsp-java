/**
 * 工作区索引构建。
 *
 * 输入：工作区根 + 排除规则；输出：`files` 记录与查询用的派生映射。
 * M1 是全量构建；增量刷新在 M5 接入。
 */

import { readFile, stat } from 'node:fs/promises'
import { relative } from 'node:path'
import { toPosix } from '../paths.mjs'
import { logError, logInfo, logWarn } from '../log.mjs'
import { extractFile } from './parse.mjs'
import { listJavaFiles } from '../workspace.mjs'

/** 构建派生映射：FQN、简单名、包、名称 → 文件、文件路径。 */
export function buildMaps(files) {
  const typesByFqn = new Map()
  const typesByName = new Map()
  const typesByPackage = new Map()
  const filesByName = new Map()
  const allTypes = []
  const fileByPath = new Map()
  const methodsByName = new Map()
  const fieldsByName = new Map()

  for (const record of Object.values(files)) {
    fileByPath.set(record.path, record)
    for (const name of record.names ?? []) {
      let paths = filesByName.get(name)
      if (paths === undefined) {
        paths = new Set()
        filesByName.set(name, paths)
      }
      paths.add(record.path)
    }
    for (const type of record.types ?? []) {
      allTypes.push(type)
      let byFqn = typesByFqn.get(type.fqn)
      if (byFqn === undefined) {
        byFqn = []
        typesByFqn.set(type.fqn, byFqn)
      }
      byFqn.push(type)
      let byName = typesByName.get(type.name)
      if (byName === undefined) {
        byName = new Set()
        typesByName.set(type.name, byName)
      }
      byName.add(type.fqn)
      if (record.package !== '') {
        let byPackage = typesByPackage.get(record.package)
        if (byPackage === undefined) {
          byPackage = new Set()
          typesByPackage.set(record.package, byPackage)
        }
        byPackage.add(type.fqn)
      }
      for (const member of type.members ?? []) {
        if (member.kind === 'method' || member.kind === 'constructor') {
          let methods = methodsByName.get(member.name)
          if (methods === undefined) {
            methods = []
            methodsByName.set(member.name, methods)
          }
          methods.push({ type, member })
        } else if (member.kind === 'field') {
          let fields = fieldsByName.get(member.name)
          if (fields === undefined) {
            fields = []
            fieldsByName.set(member.name, fields)
          }
          fields.push({ type, member })
        }
      }
    }
  }

  return {
    typesByFqn,
    typesByName,
    typesByPackage,
    filesByName,
    fileByPath,
    allTypes,
    methodsByName,
    fieldsByName,
  }
}

/**
 * 全量构建索引。
 *
 * @param {{ rootPath: string, rootUri: string, config: object, onProgress?: (done: number, total: number) => void }} options
 */
export async function buildIndex({ rootPath, rootUri, config, onProgress }) {
  const absolutePaths = await listJavaFiles(rootPath, config.excludes)
  const files = {}
  let parsed = 0
  let failed = 0
  let skipped = 0
  let totalBytes = 0

  for (const absolutePath of absolutePaths) {
    const filePath = toPosix(relative(rootPath, absolutePath))
    try {
      const info = await stat(absolutePath)
      if (info.size > config.maxFileBytes) {
        skipped += 1
        logWarn(`skip ${filePath}: ${info.size} bytes > maxFileBytes ${config.maxFileBytes}`)
        continue
      }
      const text = await readFile(absolutePath, 'utf8')
      totalBytes += info.size
      const record = await extractFile(text, filePath)
      files[filePath] = {
        ...record,
        mtimeMs: info.mtimeMs,
        size: info.size,
      }
      parsed += 1
    } catch (error) {
      failed += 1
      logError(`cannot index ${filePath}`, error)
    }
    if (onProgress !== undefined && (parsed + failed) % 200 === 0) onProgress(parsed + failed, absolutePaths.length)
  }

  logInfo(`indexed ${parsed} Java files (${failed} failed, ${skipped} skipped, ${Math.round(totalBytes / 1024)} KB)`)
  return {
    version: 1,
    rootUri,
    files,
    maps: buildMaps(files),
    stats: { fileCount: Object.keys(files).length, parsed, failed, skipped, totalBytes },
  }
}
