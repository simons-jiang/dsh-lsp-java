import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { extractFile } from '../src/index/parse.mjs'

const root = fileURLToPath(new URL('./fixtures/workspace/', import.meta.url))
const rel = 'src/main/java/com/example/'

async function parse(name) {
  const text = await readFile(`${root}${rel}${name}`, 'utf8')
  return extractFile(text, `${rel}${name}`)
}

test('接口：包、import、方法与 javadoc', async () => {
  const record = await parse('Api.java')
  assert.equal(record.package, 'com.example')
  assert.deepEqual(record.imports, [
    { fqn: 'java.util.List', simple: 'List', owner: '', isStatic: false, wildcard: false },
  ])
  assert.equal(record.types.length, 1)
  const type = record.types[0]
  assert.equal(type.fqn, 'com.example.Api')
  assert.equal(type.kind, 'interface')
  assert.deepEqual(type.mods, ['public'])
  assert.equal(type.javadoc, '订单服务。')
  assert.deepEqual(type.members.map((member) => member.name), ['list', 'detail'])
  assert.equal(type.members[0].arity, 1)
  assert.equal(type.members[0].type, 'List<Order>')
  assert.equal(type.members[0].javadoc, '按客户查订单。')
  assert.equal(type.members[1].javadoc, '查订单详情。')
  assert.equal(type.members[1].params[0].type, 'Long')
})

test('实现类：implements 关系与 override 方法', async () => {
  const record = await parse('ApiImpl.java')
  const type = record.types[0]
  assert.equal(type.fqn, 'com.example.ApiImpl')
  assert.deepEqual(type.superTypes, [{ relation: 'implements', text: 'Api' }])
  assert.deepEqual(type.members.map((member) => member.name), ['list', 'detail'])
  assert.equal(type.members.every((member) => member.hasBody), true)
})

test('调用方：字段类型、局部变量、中文/emoji javadoc', async () => {
  const record = await parse('Caller.java')
  const type = record.types[0]
  assert.match(type.javadoc, /订单/)
  assert.match(type.javadoc, /😀/)
  const field = type.members.find((member) => member.name === 'api')
  assert.equal(field.kind, 'field')
  assert.equal(field.type, 'Api')
  assert.deepEqual(field.mods, ['private', 'final'])
  const method = type.members.find((member) => member.name === 'nameOf')
  assert.equal(method.type, 'String')
  assert.equal(method.params[0].type, 'Long')
  assert.equal(method.params[0].name, 'id')
})

test('nameRange 指向标识符本身，列是 UTF-16', async () => {
  const record = await parse('Api.java')
  const detail = record.types[0].members.find((member) => member.name === 'detail')
  const lines = (await readFile(`${root}${rel}Api.java`, 'utf8')).split('\n')
  const line = lines[detail.nameRange.start.line]
  assert.equal(line.slice(detail.nameRange.start.character, detail.nameRange.end.character), 'detail')
})

test('names 收集文件内标识符', async () => {
  const record = await parse('Api.java')
  for (const name of ['Api', 'Order', 'list', 'detail', 'customerId', 'List']) {
    assert.equal(record.names.includes(name), true, `${name} should be collected`)
  }
})
