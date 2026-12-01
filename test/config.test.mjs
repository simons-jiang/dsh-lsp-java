import test from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  defaultIndexRoot,
  indexDirFor,
  isInside,
  normalizeOptions,
  rootPathOf,
  workspaceIdOf,
} from '../src/config.mjs'

test('normalizeOptions 对缺省与非法值回退', () => {
  const defaults = normalizeOptions(undefined)
  assert.equal(defaults.maxResults, 1000)
  assert.equal(defaults.maxFileBytes, 2000000)
  assert.equal(defaults.sourceJarBudget, 1200)
  assert.equal(defaults.indexDir, defaultIndexRoot())
  assert.equal(defaults.mavenRepo, '')
  assert.equal(defaults.excludes.has('target'), true)
  assert.equal(defaults.excludes.has('node_modules'), true)

  const invalid = normalizeOptions({
    indexDir: 'relative/path',
    maxResults: 0,
    maxFileBytes: 1,
    sourceJarBudget: -1,
    excludes: ['generated', 42, ''],
  })
  assert.equal(invalid.indexDir, defaultIndexRoot())
  assert.equal(invalid.maxResults, 1000)
  assert.equal(invalid.maxFileBytes, 2000000)
  assert.equal(invalid.sourceJarBudget, 1200)
  assert.equal(invalid.excludes.has('generated'), true)
  assert.equal(invalid.excludes.has(42), false)
})

test('workspaceIdOf 稳定且长度为 16', () => {
  const first = workspaceIdOf('file:///tmp/workspace')
  assert.equal(first.length, 16)
  assert.equal(first, workspaceIdOf('file:///tmp/workspace'))
  assert.notEqual(first, workspaceIdOf('file:///tmp/other'))
})

test('isInside 只承认真正的子路径', () => {
  assert.equal(isInside('/tmp/ws', '/tmp/ws/src'), true)
  assert.equal(isInside('/tmp/ws', '/tmp/ws'), false)
  assert.equal(isInside('/tmp/ws', '/tmp/other'), false)
  assert.equal(isInside('/tmp/ws', '/tmp/ws-other'), false)
})

test('indexDirFor 拒绝把索引放进工作区', () => {
  const root = '/tmp/dsh-lsp-workspace'
  const config = normalizeOptions({ indexDir: join(root, '.index') })
  const target = indexDirFor(config, root, 'file:///tmp/dsh-lsp-workspace')
  assert.equal(isInside(root, target), false)
  assert.equal(target.startsWith(defaultIndexRoot()), true)
})

test('indexDirFor 对工作区外目录按工作区 id 隔离', () => {
  const base = join(homedir(), '.dsh', 'lsp-data', 'custom')
  const config = normalizeOptions({ indexDir: base })
  const target = indexDirFor(config, '/tmp/dsh-lsp-workspace', 'file:///tmp/dsh-lsp-workspace')
  assert.equal(target, join(base, workspaceIdOf('file:///tmp/dsh-lsp-workspace')))
})

test('rootPathOf 处理 file URI 与非法输入', () => {
  assert.equal(rootPathOf('file:///tmp/a%20b'), '/tmp/a b')
  assert.equal(rootPathOf('untitled:Untitled-1'), '')
  assert.equal(rootPathOf(undefined), '')
})
