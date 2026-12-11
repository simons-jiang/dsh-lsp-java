import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { buildIndex } from '../src/index/build.mjs'
import { normalizeOptions } from '../src/config.mjs'
import { ContextStore } from '../src/resolve/context.mjs'
import { symbolAt } from '../src/resolve/symbol.mjs'
import { resolveDefinition, resolveImplementation, resolveReferences } from '../src/resolve/resolve.mjs'
import { hoverAt } from '../src/resolve/hover.mjs'

const rootPath = fileURLToPath(new URL('./fixtures/workspace', import.meta.url))
const rootUri = new URL('./fixtures/workspace', import.meta.url).href
const source = 'src/main/java/com/example/'

let index
let store

before(async () => {
  index = await buildIndex({ rootPath, rootUri, config: normalizeOptions({}) })
  store = new ContextStore({ rootPath, maxFileBytes: 2000000 })
})

after(() => store.dispose())

/** 在文件里定位 needle，返回光标处的符号、定义与悬停。 */
async function at(file, lineContains, needle, from = 0) {
  const context = await store.get(`${source}${file}`)
  assert.ok(context !== undefined, `context missing: ${file}`)
  const lines = context.text.split('\n')
  const line = lines.findIndex((text) => text.includes(lineContains))
  assert.notEqual(line, -1, `line not found: ${lineContains}`)
  const character = lines[line].indexOf(needle, from) + 1
  assert.ok(character > 0, `needle not found: ${needle}`)
  const position = { line, character }
  const symbol = symbolAt(context, position)
  assert.ok(symbol !== undefined, `symbol missing at ${file}:${line + 1}:${character}`)
  const locations = resolveDefinition(index, context, symbol, position)
  const hover = hoverAt(index, context, symbol, position)
  return { context, position, symbol, locations, hover }
}

async function implementationAt(file, lineContains, needle, from = 0) {
  const context = await store.get(`${source}${file}`)
  const lines = context.text.split('\n')
  const line = lines.findIndex((text) => text.includes(lineContains))
  const character = lines[line].indexOf(needle, from) + 1
  const position = { line, character }
  const symbol = symbolAt(context, position)
  const locations = symbol ? resolveImplementation(index, context, symbol, position) : []
  return { context, position, symbol, locations }
}

async function referencesAt(file, lineContains, needle, from = 0) {
  const context = await store.get(`${source}${file}`)
  const lines = context.text.split('\n')
  const line = lines.findIndex((text) => text.includes(lineContains))
  const character = lines[line].indexOf(needle, from) + 1
  const position = { line, character }
  const symbol = symbolAt(context, position)
  const locations = symbol ? await resolveReferences(index, context, symbol, position, store, {}) : []
  return { context, position, symbol, locations }
}

/** 位置指向的文件的那一行文本。 */
async function lineOf(location) {
  const file = fileURLToPath(location.uri)
  const lines = (await readFile(file, 'utf8')).split('\n')
  return lines[location.range.start.line]
}

test('字段接收者的方法调用 → 接口声明', async () => {
  const { symbol, locations } = await at('Caller.java', 'api.detail', 'detail')
  assert.equal(symbol.kind, 'methodCall')
  assert.equal(locations.length, 1)
  assert.match(locations[0].uri, /Api\.java$/)
  assert.match(await lineOf(locations[0]), /Order detail\(/)
})

test('局部变量接收者的方法调用 → 类声明', async () => {
  const { locations } = await at('Caller.java', 'order.getName', 'getName')
  assert.equal(locations.length, 1)
  assert.match(locations[0].uri, /Order\.java$/)
  assert.match(await lineOf(locations[0]), /public String getName\(/)
})

test('字段使用 → 字段声明', async () => {
  const { symbol, locations } = await at('Caller.java', 'api.detail', 'api')
  assert.equal(symbol.kind, 'variable')
  assert.equal(locations.length, 1)
  assert.match(locations[0].uri, /Caller\.java$/)
  assert.match(await lineOf(locations[0]), /private final Api api/)
})

test('类型引用 → 工作区类型声明', async () => {
  const order = await at('Caller.java', 'Order order', 'Order')
  assert.equal(order.symbol.kind, 'typeReference')
  assert.match(await lineOf(order.locations[0]), /public class Order/)

  const apiContext = await store.get(`${source}ApiImpl.java`)
  const apiLines = apiContext.text.split('\n')
  const apiLine = apiLines.findIndex((text) => text.includes('implements Api'))
  const apiFrom = apiLines[apiLine].indexOf('implements ') + 'implements '.length
  const api = await at('ApiImpl.java', 'implements Api', 'Api', apiFrom)
  assert.match(api.locations[0].uri, /Api\.java$/)
  assert.match(await lineOf(api.locations[0]), /public interface Api/)
})

test('构造调用 → 类型声明（隐式构造器）', async () => {
  const { symbol, locations } = await at('Caller.java', 'new ApiImpl', 'ApiImpl')
  assert.equal(symbol.kind, 'constructorCall')
  assert.match(locations[0].uri, /ApiImpl\.java$/)
  assert.match(await lineOf(locations[0]), /public class ApiImpl/)
})

test('参数使用 → 参数声明', async () => {
  const { symbol, locations } = await at('Caller.java', 'api.detail(id)', 'id')
  assert.equal(symbol.kind, 'variable')
  assert.match(await lineOf(locations[0]), /nameOf\(Long id\)/)
})

test('声明自身 → 自身', async () => {
  const method = await at('Api.java', 'Order detail', 'detail')
  assert.equal(method.symbol.kind, 'methodDeclaration')
  assert.equal(method.locations.length, 1)
  assert.match(await lineOf(method.locations[0]), /Order detail\(/)

  const field = await at('Caller.java', 'private final Api api', 'api')
  assert.equal(field.symbol.kind, 'fieldDeclaration')
  assert.match(await lineOf(field.locations[0]), /private final Api api/)
})

test('悬停：方法签名、owner 与 javadoc', async () => {
  const { hover } = await at('Caller.java', 'api.detail', 'detail')
  assert.equal(hover.contents.kind, 'markdown')
  assert.match(hover.contents.value, /Order detail\(Long id\)/)
  assert.match(hover.contents.value, /com\.example\.Api#detail/)
  assert.match(hover.contents.value, /查订单详情/)

  const nameOf = await at('Api.java', 'Order detail', 'detail')
  assert.match(nameOf.hover.contents.value, /查订单详情/)
})

test('悬停：字段与局部变量', async () => {
  const field = await at('Caller.java', 'api.detail', 'api')
  assert.match(field.hover.contents.value, /private final Api api/)
  const local = await at('Caller.java', 'Order order', 'order', 'Order '.length)
  assert.match(local.hover.contents.value, /Order order/)
})

test('外部类型（List/String）在 M1 没有位置', async () => {
  const list = await at('Api.java', 'List<Order>', 'List')
  assert.deepEqual(list.locations, [])
  const string = await at('Caller.java', 'String nameOf', 'String')
  assert.deepEqual(string.locations, [])
})


test('泛型容器：List<Order>.get(0).getName() → Order 的方法', async () => {
  const { locations } = await at('Features.java', 'orders.get(0).getName', 'getName')
  assert.equal(locations.length, 1)
  assert.match(await lineOf(locations[0]), /public String getName\(/)
})

test('Lombok 访问器 → 字段；静态 import → 方法', async () => {
  const accessor = await at('Features.java', 'lombokOrder.getAmount', 'getAmount')
  assert.match(await lineOf(accessor.locations[0]), /private String amount/)

  // 访问器是父类 @Data 生成的，字段不在接收者自己的类里。
  const inherited = await at('Features.java', 'lombokOrder.getReviserId', 'getReviserId')
  assert.match(await lineOf(inherited.locations[0]), /private Long reviserId/)

  const staticImport = await at('Features.java', 'label(1L)', 'label(')
  assert.match(staticImport.locations[0].uri, /Helper\.java$/)
  assert.match(await lineOf(staticImport.locations[0]), /public static String label/)
})

test('枚举、record、注解、内部类', async () => {
  const constant = await at('Features.java', 'Kind value', 'FIRST')
  assert.match(await lineOf(constant.locations[0]), /FIRST\("first"\)/)

  const enumMethod = await at('Features.java', 'kind.label()', 'label')
  assert.match(await lineOf(enumMethod.locations[0]), /public String label\(\)/)

  const component = await at('Features.java', 'point.x()', 'x()')
  assert.match(await lineOf(component.locations[0]), /public record Point\(int x/)

  const annotation = await at('Features.java', '@Marker(value', 'Marker')
  assert.match(await lineOf(annotation.locations[0]), /public @interface Marker/)

  const attribute = await at('Features.java', '@Marker(value', 'value')
  assert.match(await lineOf(attribute.locations[0]), /String value\(\) default/)

  const nested = await at('Features.java', 'Inner inner', 'Inner')
  assert.match(await lineOf(nested.locations[0]), /public static class Inner/)

  const bare = await at('Features.java', 'return first', 'annotate')
  assert.match(await lineOf(bare.locations[0]), /public String annotate\(\)/)
})

test('实现：接口方法声明与调用都返回实现方法', async () => {
  const declaration = await implementationAt('Api.java', 'Order detail', 'detail')
  assert.equal(declaration.locations.length, 1)
  assert.match(await lineOf(declaration.locations[0]), /public Order detail/)

  const call = await implementationAt('Caller.java', 'api.detail', 'detail')
  assert.equal(call.locations.length, 1)
  assert.match(await lineOf(call.locations[0]), /public Order detail/)
})

test('引用：方法/类型/字段/局部变量/枚举/record 组件', async () => {
  const method = await referencesAt('Api.java', 'Order detail', 'detail')
  assert.equal(method.locations.length, 2)
  assert.match(method.locations[0].uri, /Api\.java$/)
  assert.match(method.locations[1].uri, /Caller\.java$/)

  const type = await referencesAt('Caller.java', 'Order order', 'Order')
  assert.ok(type.locations.length >= 5)
  assert.equal(type.locations.some((location) => /Features\.java$/.test(location.uri)), true)

  const field = await referencesAt('Caller.java', 'api.detail', 'api')
  assert.equal(field.locations.length, 2)

  const local = await referencesAt('Caller.java', 'Order order', 'order', 'Order '.length)
  assert.equal(local.locations.length, 2)

  const constant = await referencesAt('Features.java', 'Kind.FIRST', 'FIRST')
  assert.equal(constant.locations.length, 2)
  assert.equal(constant.locations.some((location) => /Features\.java$/.test(location.uri)), true)

  const component = await referencesAt('Features.java', 'point.x()', 'x()')
  assert.equal(component.locations.length, 3)
  assert.equal(component.locations.some((location) => /Features\.java$/.test(location.uri)), true)
  assert.equal(component.locations.some((location) => /Point\.java$/.test(location.uri)), true)

  const staticImport = await referencesAt('Helper.java', 'String label', 'label')
  assert.ok(staticImport.locations.length >= 2)
})
