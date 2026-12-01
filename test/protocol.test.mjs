import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { startClient } from './helpers/lsp-client.mjs'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const bin = join(packageRoot, 'bin', 'dsh-lsp-java.mjs')
const fixtureRoot = join(packageRoot, 'test', 'fixtures', 'workspace')

/** 工作区快照：相对路径 → mtime:size:sha256。 */
async function snapshot(root) {
  const result = new Map()
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) {
        await walk(absolute)
        continue
      }
      if (!entry.isFile()) continue
      const info = await stat(absolute)
      const hash = createHash('sha256').update(await readFile(absolute)).digest('hex')
      result.set(relative(root, absolute), `${info.mtimeMs}:${info.size}:${hash}`)
    }
  }
  await walk(root)
  return result
}

test('stdio 协议：握手、能力、定义/悬停、索引落盘、工作区零写入', async (t) => {
  const indexDir = await mkdtemp(join(tmpdir(), 'dsh-lsp-java-index-'))
  t.after(() => rm(indexDir, { recursive: true, force: true }))

  const before = await snapshot(fixtureRoot)
  const client = await startClient({ bin, cwd: packageRoot })
  t.after(() => client.kill())

  const rootUri = pathToFileURL(fixtureRoot).href
  const initialized = await client.request('initialize', {
    processId: null,
    rootUri,
    workspaceFolders: [{ uri: rootUri, name: 'workspace' }],
    capabilities: {
      general: { positionEncodings: ['utf-16'] },
      workspace: { workspaceFolders: true, configuration: true },
    },
    initializationOptions: { indexDir },
  })

  assert.equal(initialized.capabilities.positionEncoding, 'utf-16')
  assert.equal(initialized.capabilities.textDocumentSync.openClose, true)
  assert.equal(initialized.capabilities.textDocumentSync.change, 1)
  assert.equal(initialized.capabilities.definitionProvider, true)
  assert.equal(initialized.capabilities.referencesProvider, true)
  assert.equal(initialized.capabilities.implementationProvider, true)
  assert.equal(initialized.capabilities.hoverProvider, true)
  assert.equal(initialized.serverInfo.name, 'dsh-lsp-java')

  client.notify('initialized', {})

  const file = join(fixtureRoot, 'src', 'main', 'java', 'com', 'example', 'Caller.java')
  const text = await readFile(file, 'utf8')
  const lines = text.split('\n')
  const line = lines.findIndex((entry) => entry.includes('api.detail'))
  const character = lines[line].indexOf('detail') + 1
  const position = { line, character }
  const uri = pathToFileURL(file).href
  client.notify('textDocument/didOpen', {
    textDocument: { uri, languageId: 'java', version: 1, text },
  })
  client.notify('textDocument/didClose', { textDocument: { uri } })

  const definition = await client.request('textDocument/definition', { textDocument: { uri }, position })
  assert.equal(Array.isArray(definition), true)
  assert.equal(definition.length, 1)
  assert.match(definition[0].uri, /Api\.java$/)

  const hover = await client.request('textDocument/hover', { textDocument: { uri }, position })
  assert.equal(hover.contents.kind, 'markdown')
  assert.match(hover.contents.value, /Order detail\(Long id\)/)
  assert.match(hover.contents.value, /com\.example\.Api#detail/)

  const references = await client.request('textDocument/references', {
    textDocument: { uri },
    position,
    context: { includeDeclaration: true },
  })
  assert.equal(references.length, 2)
  assert.match(references[0].uri, /Api\.java$/)
  assert.match(references[1].uri, /Caller\.java$/)

  const implementation = await client.request('textDocument/implementation', { textDocument: { uri }, position })
  assert.equal(implementation.length, 1)
  assert.match(implementation[0].uri, /ApiImpl\.java$/)

  await client.shutdown()
  assert.equal(client.exitCode, 0)
  assert.match(client.stderr, /indexed 11 Java files/)

  const after = await snapshot(fixtureRoot)
  assert.deepEqual(after, before, 'server must not write anything under the workspace')
  const indexEntries = await readdir(indexDir)
  assert.equal(indexEntries.length, 1, 'one index directory per workspace')
  const indexFiles = await readdir(join(indexDir, indexEntries[0]))
  assert.equal(indexFiles.includes('index.json.gz'), true)
  assert.equal(indexFiles.includes('manifest.json'), true)
})
