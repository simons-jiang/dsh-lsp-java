/**
 * 开发工具：打印 tree-sitter-java 的语法树（类型、字段名、位置、文本片段）。
 *
 * 用法：node tools/ast-dump.mjs <file.java>
 */

import { readFile } from 'node:fs/promises'
import { Parser, Language } from 'web-tree-sitter'

const file = process.argv[2]
if (file === undefined) {
  console.error('usage: node tools/ast-dump.mjs <file.java>')
  process.exit(2)
}

await Parser.init()
const language = await Language.load(await readFile(new URL('../vendor/tree-sitter-java.wasm', import.meta.url)))
const parser = new Parser()
parser.setLanguage(language)
const source = await readFile(file, 'utf8')
const tree = parser.parse(source)

function textOf(node) {
  const text = node.text.replace(/\s+/g, ' ')
  return text.length > 60 ? `${text.slice(0, 57)}...` : text
}

function walk(node, depth) {
  const named = node.isNamed ? '' : ' (anon)'
  const fieldName = node.parent === null
    ? ''
    : (() => {
        // web-tree-sitter 没有直接给“我是父节点的哪个字段”，用父节点逐一比对。
        for (let index = 0; index < node.parent.childCount; index += 1) {
          if (node.parent.child(index).equals(node)) {
            for (const candidate of ['name', 'type', 'declarator', 'body', 'parameters', 'object', 'arguments', 'field', 'scope', 'value', 'superclass', 'interfaces', 'typeParameters', 'typeParameters']) {
              const child = node.parent.childForFieldName(candidate)
              if (child !== null && child.equals(node)) return ` ${candidate}:`
            }
          }
        }
        return ''
      })()
  console.log(`${'  '.repeat(depth)}${node.type}${named}${fieldName} [${node.startPosition.row}:${node.startPosition.column}-${node.endPosition.row}:${node.endPosition.column}] ${textOf(node)}`)
  for (const child of node.children) walk(child, depth + 1)
}

walk(tree.rootNode, 0)
