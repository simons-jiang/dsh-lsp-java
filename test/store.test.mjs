import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadIndex, saveIndex } from '../src/index/store.mjs'

const rootUri = 'file:///tmp/dsh-lsp-store-workspace'

test('索引保存/加载往返，根 URI 不匹配时失效', async (t) => {
  const indexDir = await mkdtemp(join(tmpdir(), 'dsh-lsp-store-'))
  t.after(() => rm(indexDir, { recursive: true, force: true }))

  const files = {
    'src/A.java': { path: 'src/A.java', package: 'p', imports: [], types: [], names: ['A'] },
  }
  await saveIndex(indexDir, { rootUri, files })

  const loaded = await loadIndex(indexDir, rootUri)
  assert.ok(loaded !== undefined)
  assert.equal(loaded.rootUri, rootUri)
  assert.deepEqual(loaded.files, files)

  assert.equal(await loadIndex(indexDir, 'file:///tmp/other'), undefined)
  assert.equal(await loadIndex(join(indexDir, 'missing'), rootUri), undefined)
})
