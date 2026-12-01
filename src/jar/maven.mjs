/**
 * Maven 本地仓库定位。
 *
 * 优先级：显式配置 → `~/.m2/settings.xml` 的 `<localRepository>`（先剥 XML 注释）
 * → `~/.m2/repository`。只读，不调用 Maven。
 */

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { logWarn } from '../log.mjs'

/** 从 settings.xml 取 localRepository；没有或不存在返回空串。 */
function repositoryFromSettings() {
  const settings = join(homedir(), '.m2', 'settings.xml')
  if (!existsSync(settings)) return ''
  try {
    const xml = readFileSync(settings, 'utf8').replace(/<!--[\s\S]*?-->/g, '')
    const match = /<localRepository>\s*([^<]+?)\s*<\/localRepository>/.exec(xml)
    if (match === null) return ''
    const path = match[1].trim()
    if (path === '') return ''
    if (!existsSync(path)) {
      logWarn(`settings.xml localRepository does not exist: ${path}`)
      return ''
    }
    return path
  } catch (error) {
    logWarn(`cannot read ${settings}: ${error instanceof Error ? error.message : String(error)}`)
    return ''
  }
}

/**
 * 解析 Maven 本地仓库。
 *
 * @param {string} configured - `initializationOptions.mavenRepo`。
 * @returns {string} 仓库绝对路径；找不到返回空串。
 */
export function detectMavenRepo(configured) {
  if (typeof configured === 'string' && configured.trim() !== '') {
    const path = configured.trim()
    if (existsSync(path)) return path
    logWarn(`mavenRepo does not exist: ${path}`)
  }
  const fromSettings = repositoryFromSettings()
  if (fromSettings !== '') return fromSettings
  const fallback = join(homedir(), '.m2', 'repository')
  return existsSync(fallback) ? fallback : ''
}
