/**
 * 外部类型：从 Maven sources jar 按需解析，并把源码镜像到索引目录。
 *
 * 只在工作区类型解析不到 FQN 时调用；解析结果是普通 TypeDecl，额外带 `record`
 * 与绝对 `file`，这样定义/悬停/引用可以复用同一套解析器。
 */

import { ensureParser, extractFileSync } from '../index/parse.mjs'
import { logInfo, logWarn } from '../log.mjs'
import { detectMavenRepo } from './maven.mjs'
import { extractSourceFile, findSourceEntry } from './sources.mjs'

/**
 * 初始化外部解析器。
 *
 * @param {object} index - buildIndex 返回的索引对象。
 * @param {{ indexDir: string, config: object }} options
 */
export async function initExternal(index, { indexDir, config }) {
  index.indexDir = indexDir
  index.config = config
  await ensureParser()
  const repository = detectMavenRepo(config.mavenRepo)
  index.external = {
    repository,
    budget: config.sourceJarBudget,
    indexDir,
    types: new Map(),
    records: new Map(),
    misses: new Set(),
  }
  index.externalType = (fqn) => externalTypeFor(index, fqn)
  if (repository === '') {
    logWarn('Maven repository not found; external symbols will not resolve')
  } else {
    logInfo(`Maven sources repository: ${repository}`)
  }
}

/** 从文件记录里按 FQN 找类型，找不到时按简单名兜底。 */
function pickType(record, fqn) {
  const exact = record.types.find((type) => type.fqn === fqn)
  if (exact !== undefined) return exact
  const simple = fqn.split('.').pop()
  const matches = record.types.filter((type) => type.name === simple)
  return matches.length === 1 ? matches[0] : undefined
}

/**
 * 取外部类型声明；没有 sources jar 时返回 undefined。
 *
 * @param {object} index
 * @param {string} fqn
 * @returns {object|undefined}
 */
export function externalTypeFor(index, fqn) {
  const external = index.external
  if (external === undefined || external.repository === '' || typeof fqn !== 'string' || fqn === '') return undefined
  if (external.types.has(fqn)) return external.types.get(fqn)
  if (external.misses.has(fqn)) return undefined

  const found = findSourceEntry(external.repository, fqn, external.budget)
  if (found === undefined) {
    external.misses.add(fqn)
    return undefined
  }
  const recordKey = `${found.jar}|${found.entry}`
  let record = external.records.get(recordKey)
  if (record === undefined) {
    try {
      record = extractFileSync(found.text, found.entry)
    } catch (error) {
      logWarn(`cannot parse ${recordKey}: ${error instanceof Error ? error.message : String(error)}`)
      external.misses.add(fqn)
      return undefined
    }
    external.records.set(recordKey, record)
  }
  const type = pickType(record, fqn)
  if (type === undefined) {
    external.misses.add(fqn)
    return undefined
  }
  const file = extractSourceFile(external.indexDir, found.jar, found.entry, found.text)
  const resolved = { ...type, file, record, external: true }
  external.types.set(fqn, resolved)
  logInfo(`external type ${fqn} -> ${file}`)
  return resolved
}
