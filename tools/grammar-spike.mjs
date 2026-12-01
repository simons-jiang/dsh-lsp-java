// grammar ABI 与位置语义的一次性验证：确认 wasm 能加载，并观察 tree-sitter 的 column 是字节还是 UTF-16。
import { readFile } from 'node:fs/promises'
import { Parser, Language, LANGUAGE_VERSION, MIN_COMPATIBLE_VERSION } from 'web-tree-sitter'

const wasm = new URL('../vendor/tree-sitter-java.wasm', import.meta.url)
await Parser.init()
const language = await Language.load(await readFile(wasm))
console.log(JSON.stringify({
  abiVersion: language.abiVersion,
  runtimeVersion: LANGUAGE_VERSION,
  minCompatibleVersion: MIN_COMPATIBLE_VERSION,
  name: language.name,
}))

const parser = new Parser()
parser.setLanguage(language)

const source = [
  'package com.foo;',
  '',
  '/** 中文文档 */',
  'public class Bar {',
  '  private String name;',
  '  public String getName() { return name; }',
  '  void run() { log.info("中文"); }',
  '}',
  '',
].join('\n')

const tree = parser.parse(source)
console.log(tree.rootNode.toString())

const found = []
function visit(current) {
  if (current.type === 'method_declaration' || current.type === 'method_invocation') {
    const name = current.childForFieldName('name')
    if (name !== null) {
      const line = source.split('\n')[name.startPosition.row]
      found.push({
        type: current.type,
        name: name.text,
        row: name.startPosition.row,
        column: name.startPosition.column,
        line,
        utf16Column: line.indexOf(name.text),
      })
    }
  }
  for (const child of current.children) visit(child)
}
visit(tree.rootNode)
console.log(JSON.stringify(found, null, 2))
