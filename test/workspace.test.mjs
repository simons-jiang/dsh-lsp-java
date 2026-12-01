import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { DEFAULT_EXCLUDES } from '../src/config.mjs'
import { listJavaFiles } from '../src/workspace.mjs'

test('listJavaFiles 只收 .java，并跳过排除目录与隐藏目录', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-lsp-scan-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const files = [
    'src/main/java/A.java',
    'src/main/java/deep/B.java',
    'src/main/java/notes.txt',
    'target/C.java',
    'node_modules/D.java',
    '.git/E.java',
    'build/F.java',
  ]
  for (const file of files) {
    const absolute = join(root, file)
    await mkdir(join(absolute, '..'), { recursive: true })
    await writeFile(absolute, 'class Placeholder {}', 'utf8')
  }

  const found = await listJavaFiles(root, new Set(DEFAULT_EXCLUDES))
  const relativeFound = found.map((path) => relative(root, path)).sort()
  assert.deepEqual(relativeFound, ['src/main/java/A.java', 'src/main/java/deep/B.java'])
})
