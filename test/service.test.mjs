import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildIndex } from '../src/index/build.mjs'
import { saveIndex } from '../src/index/store.mjs'
import { normalizeOptions, workspaceIdOf } from '../src/config.mjs'
import { createService } from '../src/service.mjs'

const rootPath = fileURLToPath(new URL('./fixtures/workspace', import.meta.url))
const rootUri = pathToFileURL(rootPath).href
const source = 'src/main/java/com/example/'

let base
let service

before(async () => {
  base = await mkdtemp(join(tmpdir(), 'dsh-lsp-service-'))
  const config = normalizeOptions({ indexDir: base })
  const workspaceIndexDir = join(base, workspaceIdOf(rootUri))
  const index = await buildIndex({ rootPath, rootUri, config })
  await saveIndex(workspaceIndexDir, index)
  service = createService({
    rootPath,
    rootUri,
    indexDir: workspaceIndexDir,
    config,
    documents: undefined,
  })
  await service.warmUp()
})

after(async () => {
  service.dispose()
  await rm(base, { recursive: true, force: true })
})

test('服务层：暖启动命中缓存并返回四个操作', async () => {
  assert.equal(service.index.stats.cached, true)

  const file = join(rootPath, `${source}Caller.java`)
  const text = await readFile(file, 'utf8')
  const lines = text.split('\n')
  const line = lines.findIndex((entry) => entry.includes('api.detail'))
  const character = lines[line].indexOf('detail') + 1
  const uri = pathToFileURL(file).href
  const position = { line, character }

  const definitions = await service.definition({ textDocument: { uri }, position })
  assert.equal(definitions.length, 1)
  assert.match(definitions[0].uri, /Api\.java$/)

  const hover = await service.hover({ textDocument: { uri }, position })
  assert.match(hover.contents.value, /Order detail\(Long id\)/)

  const references = await service.references({ textDocument: { uri }, position })
  assert.equal(references.length, 2)

  const implementations = await service.implementation({ textDocument: { uri }, position })
  assert.equal(implementations.length, 1)
  assert.match(implementations[0].uri, /ApiImpl\.java$/)
})
