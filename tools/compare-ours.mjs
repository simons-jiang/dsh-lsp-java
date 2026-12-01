#!/usr/bin/env node
/**
 * 用与 compare-intellij.py 相同的用例测 dsh-lsp-java。
 *
 * 用法：node tools/compare-ours.mjs <repo> [indexBase]
 */

import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { normalizeOptions, workspaceIdOf } from '../src/config.mjs'
import { buildIndex } from '../src/index/build.mjs'
import { loadIndex, saveIndex } from '../src/index/store.mjs'
import { createService } from '../src/service.mjs'

const rootPath = fileURLToPath(new URL(process.argv[2] ?? '/Users/simon/Documents/workspace/pims-warehouse-service', 'file:///'))
const indexBase = process.argv[3] ?? '/tmp/dsh-lsp-perf'
const rootUri = pathToFileURL(rootPath).href
const workspaceDir = join(indexBase, workspaceIdOf(rootUri))
const config = normalizeOptions({ indexDir: indexBase })

let index = await loadIndex(workspaceDir, rootUri)
if (index === undefined) {
  const started = Date.now()
  index = await buildIndex({ rootPath, rootUri, config })
  await saveIndex(workspaceDir, index)
  console.log(JSON.stringify({ event: 'cold', ms: Date.now() - started, files: index.stats.fileCount }))
}

const service = createService({ rootPath, rootUri, indexDir: workspaceDir, config, documents: undefined })
const warmStart = Date.now()
await service.warmUp()
const warmMs = Date.now() - warmStart
const indexPath = join(workspaceDir, 'index.json.gz')
const indexSize = (await stat(indexPath)).size
const rawSize = gunzipSync(await readFile(indexPath)).length
const indexInfo = { warmMs, indexBytes: indexSize, fileCount: service.index.stats.fileCount, cached: service.index.stats.cached }

const files = {
  controller: join(rootPath, 'pims-warehouse-service-application/src/main/java/com/yibuyun/pims/warehouse/controller/web/ProductWarehouseStockController.java'),
  service: join(rootPath, 'pims-warehouse-service-application/src/main/java/com/yibuyun/pims/warehouse/service/ProductWarehouseStockService.java'),
  inventory: join(rootPath, 'pims-warehouse-service-application/src/main/java/com/yibuyun/pims/warehouse/service/impl/JstInventoryServiceImpl.java'),
  handler: join(rootPath, 'pims-warehouse-service-application/src/main/java/com/yibuyun/pims/warehouse/handler/taskOut/InventoryAllocationOutHandler.java'),
}
const cases = [
  ['definition', 'controller', 'productWarehouseStockService.fixDefectiveStock', 'fixDefectiveStock', 'service 调用 → 定义'],
  ['implementation', 'service', 'void fixDefectiveStock', 'fixDefectiveStock', '接口方法声明 → 实现'],
  ['references', 'service', 'void fixDefectiveStock', 'fixDefectiveStock', '接口方法声明 → 引用'],
  ['definition', 'inventory', 'jstAllocateKcUploadConfig.getGoCoId', 'getGoCoId', 'Lombok getter → 字段'],
  ['definition', 'handler', 'new SkuQueryReq()', 'SkuQueryReq', '外部 SDK 类 → 定义'],
  ['hover', 'controller', 'productWarehouseStockService.fixDefectiveStock', 'fixDefectiveStock', 'service 调用 → 悬停'],
]

function positionOf(text, lineContains, needle) {
  const lines = text.split('\n')
  const line = lines.findIndex((entry) => entry.includes(lineContains))
  return { line, character: lines[line].indexOf(needle) + 1 }
}

const results = []
for (const [operation, key, lineContains, needle, label] of cases) {
  const file = files[key]
  const text = await readFile(file, 'utf8')
  const position = positionOf(text, lineContains, needle)
  const uri = pathToFileURL(file).href
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const params = { textDocument: { uri }, position }
    if (operation === 'references') params.context = { includeDeclaration: true }
    const started = Date.now()
    let result
    let error
    try {
      result = await service[operation](params)
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure)
    }
    const ms = Date.now() - started
    const count = Array.isArray(result) ? result.length : (result ? 1 : 0)
    const hover = operation === 'hover' && result?.contents?.value
      ? result.contents.value.split('\n')[1]
      : ''
    results.push({ label, operation, attempt, ms, count, error, hover })
    console.log(JSON.stringify(results[results.length - 1]))
  }
}

const summary = []
for (const [operation, , , , label] of cases) {
  const items = results.filter((entry) => entry.label === label)
  const times = items.map((entry) => entry.ms)
  summary.push({
    label,
    operation,
    minMs: Math.min(...times),
    medianMs: times.sort((left, right) => left - right)[1],
    maxMs: Math.max(...times),
    counts: items.map((entry) => entry.count),
  })
}
console.log(JSON.stringify({
  event: 'ours',
  index: { ...indexInfo, indexMB: Math.round(indexSize / 1024 / 1024 * 100) / 100, rawMB: Math.round(rawSize / 1024 / 1024 * 100) / 100 },
  summary,
  rssMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
}, null, 2))
service.dispose()
