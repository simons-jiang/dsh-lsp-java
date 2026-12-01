import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeZip } from './helpers/zip.mjs'
import { buildIndex } from '../src/index/build.mjs'
import { normalizeOptions } from '../src/config.mjs'
import { ContextStore } from '../src/resolve/context.mjs'
import { symbolAt } from '../src/resolve/symbol.mjs'
import { resolveDefinition, resolveReferences } from '../src/resolve/resolve.mjs'
import { hoverAt } from '../src/resolve/hover.mjs'
import { initExternal } from '../src/jar/external.mjs'
import { resetSourceJarCaches } from '../src/jar/sources.mjs'

const rootPath = fileURLToPath(new URL('./fixtures/workspace', import.meta.url))
const rootUri = new URL('./fixtures/workspace', import.meta.url).href
const source = 'src/main/java/com/example/'

const externalSource = `package com.example.ext;

/**
 * 外部工具。
 */
public final class ExternalUtil {
    private ExternalUtil() {
    }

    /**
     * 包裹。
     */
    public static String wrap(String value) {
        return "[" + value + "]";
    }
}
`

let repository
let indexDir
let index
let store

before(async () => {
  repository = await mkdtemp(join(tmpdir(), 'dsh-lsp-m2-'))
  indexDir = await mkdtemp(join(tmpdir(), 'dsh-lsp-ext-'))
  const jarDir = join(repository, 'com', 'example', 'ext', '1.0')
  await mkdir(jarDir, { recursive: true })
  await writeFile(
    join(jarDir, 'external-1.0-sources.jar'),
    makeZip([{ name: 'com/example/ext/ExternalUtil.java', data: externalSource }]),
  )
  const config = normalizeOptions({ mavenRepo: repository, indexDir })
  index = await buildIndex({ rootPath, rootUri, config })
  await initExternal(index, { indexDir, config })
  store = new ContextStore({ rootPath, maxFileBytes: 2000000 })
})

after(async () => {
  store.dispose()
  resetSourceJarCaches()
  await rm(repository, { recursive: true, force: true })
  await rm(indexDir, { recursive: true, force: true })
})

async function at(lineContains, needle, from = 0) {
  const context = await store.get(`${source}UsesExternal.java`)
  assert.ok(context !== undefined)
  const lines = context.text.split('\n')
  const line = lines.findIndex((text) => text.includes(lineContains))
  const character = lines[line].indexOf(needle, from) + 1
  const position = { line, character }
  const symbol = symbolAt(context, position)
  assert.ok(symbol !== undefined)
  return {
    context,
    position,
    symbol,
    locations: resolveDefinition(index, context, symbol, position),
    hover: hoverAt(index, context, symbol, position),
  }
}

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

test('外部类型引用 → sources jar 镜像位置', async () => {
  const { locations } = await at('ExternalUtil.wrap', 'ExternalUtil')
  assert.equal(locations.length, 1)
  assert.match(locations[0].uri, /ExternalUtil\.java$/)
  const target = fileURLToPath(locations[0].uri)
  assert.ok(target.startsWith(join(indexDir, 'jar-sources')))
  const lines = (await readFile(target, 'utf8')).split('\n')
  assert.match(lines[locations[0].range.start.line], /public final class ExternalUtil/)
})

test('外部静态方法 → 定义与悬停', async () => {
  const method = await at('ExternalUtil.wrap', 'wrap')
  assert.equal(method.symbol.kind, 'methodCall')
  assert.equal(method.locations.length, 1)
  const lines = (await readFile(fileURLToPath(method.locations[0].uri), 'utf8')).split('\n')
  assert.match(lines[method.locations[0].range.start.line], /public static String wrap/)
  assert.match(method.hover.contents.value, /public static String wrap\(String value\)/)
  assert.match(method.hover.contents.value, /包裹/)
})

test('外部声明的引用：声明 + 工作区调用点', async () => {
  const { context, position, symbol } = await at('ExternalUtil.wrap', 'wrap')
  const references = await resolveReferences(index, context, symbol, position, store, {})
  assert.equal(references.length, 2)
  assert.equal(references.some((location) => /UsesExternal\.java$/.test(location.uri)), true)
  assert.equal(references.some((location) => /ExternalUtil\.java$/.test(location.uri)), true)
})

test('外部解析不写工作区', async () => {
  const before = await snapshot(rootPath)
  await at('ExternalUtil.wrap', 'wrap')
  const after = await snapshot(rootPath)
  assert.deepEqual(after, before)
})
