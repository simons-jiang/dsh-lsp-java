/**
 * 文件大纲：把一棵 Java 语法树投影成目录符号。
 *
 * 存在的理由有两个：
 * 1. 它是 `textDocument/documentSymbol` 的标准实现，编辑器/客户端可以直接拿目录；
 * 2. 它以**纯函数**导出（`symbolsOfSource` / `flatSymbols`），宿主想回答
 *    「这个调用点属于哪个方法」时，不需要为了一个位置再起一个语言服务器进程。
 *
 * 位置直接用 tree-sitter 的 `startPosition`/`endPosition`——实测是 UTF-16 列，
 * 与 LSP 的 `character` 单位一致（`tools/grammar-spike.mjs` 有证据）。
 *
 * 为什么要单独抽一层：调用方（dsh-ide-window）分组「模块 → 包 → 类 → 方法 →
 * 调用点」时，LSP 的 `findReferences` 只给位置，不给归属；靠正则猜归属会漏掉
 * 嵌套泛型、跨行签名这类写法（用户实测）。语法树本来就知道每个节点的范围，
 * 用它回答归属是精确的。
 */

import { ensureParser, parseSourceSync, pointOf } from './index/parse.mjs'

/** LSP `SymbolKind` 的取值，客户端按它画图标。 */
const KIND_ID = {
  class: 5,
  interface: 11,
  enum: 10,
  record: 23,
  annotation: 11,
  method: 6,
  constructor: 9,
  field: 8,
  enumConstant: 22,
  initializer: 12,
}

/** tree-sitter 节点类型 → 记号种类。 */
const TYPE_KIND = {
  class_declaration: 'class',
  interface_declaration: 'interface',
  enum_declaration: 'enum',
  record_declaration: 'record',
  annotation_type_declaration: 'annotation',
}

const TYPE_NODE_TYPES = new Set(Object.keys(TYPE_KIND))

function fieldOf(node, name) {
  const child = node.childForFieldName(name)
  return child === null ? undefined : child
}

/** 一个节点覆盖的 LSP 范围。 */
function rangeOfNode(node) {
  return { start: pointOf(node.startPosition), end: pointOf(node.endPosition) }
}

/** 名字节点；树里没有名字时返回 undefined。 */
function nameNodeOf(node) {
  return fieldOf(node, 'name')
}

function nameOf(node) {
  return nameNodeOf(node)?.text ?? ''
}

/** 形参列表里每个参数的**类型**文本（不含形参名）。 */
function parameterTypesOf(node) {
  const parameters = fieldOf(node, 'parameters')
  if (parameters === undefined) return []
  return parameters.namedChildren
    .filter((child) => child.type === 'formal_parameter' || child.type === 'spread_parameter')
    .map((child) => {
      const type = fieldOf(child, 'type')
        ?? child.namedChildren.find((candidate) => candidate.type.endsWith('_type')
          || candidate.type === 'type_identifier'
          || candidate.type === 'generic_type'
          || candidate.type === 'scoped_type_identifier'
          || candidate.type === 'array_type')
      const text = type?.text.trim() ?? ''
      return child.type === 'spread_parameter' ? `${text}...` : text
    })
    .filter((text) => text !== '')
}

/** `名字(类型, 类型)`：分组标题直接显示它，和界面上的方法签名一致。 */
function signatureOf(node, name) {
  return `${name}(${parameterTypesOf(node).join(', ')})`
}

function makeSymbol(node, kind, name, detail, selectionNode) {
  return {
    name,
    kind,
    detail,
    range: rangeOfNode(node),
    selectionRange: selectionNode === undefined ? rangeOfNode(node) : rangeOfNode(selectionNode),
    children: [],
  }
}

/** 类体里的成员符号；`body` 是 class_body / interface_body / enum_body 等。 */
function memberSymbols(body) {
  const symbols = []
  for (const child of body.namedChildren) {
    if (TYPE_NODE_TYPES.has(child.type)) {
      symbols.push(typeSymbol(child))
      continue
    }
    if (child.type === 'method_declaration') {
      symbols.push(makeSymbol(child, 'method', nameOf(child), signatureOf(child, nameOf(child)), nameNodeOf(child)))
      continue
    }
    if (child.type === 'annotation_type_element_declaration') {
      // 注解元素 `String value();`：语法上像方法，目录里也按方法显示。
      symbols.push(makeSymbol(child, 'method', nameOf(child), signatureOf(child, nameOf(child)), nameNodeOf(child)))
      continue
    }
    if (child.type === 'constructor_declaration') {
      symbols.push(makeSymbol(child, 'constructor', nameOf(child), signatureOf(child, nameOf(child)), nameNodeOf(child)))
      continue
    }
    if (child.type === 'field_declaration' || child.type === 'constant_declaration') {
      symbols.push(...fieldSymbols(child))
      continue
    }
    if (child.type === 'enum_constant') {
      symbols.push(makeSymbol(child, 'enumConstant', nameOf(child), '', nameNodeOf(child)))
      continue
    }
    if (child.type === 'static_initializer') {
      // 静态块没有名字；调用点落在里面时，宿主据此显示「静态块」。
      symbols.push(makeSymbol(child, 'initializer', 'static {}', '', undefined))
      continue
    }
    if (child.type === 'block') {
      symbols.push(makeSymbol(child, 'initializer', '{}', '', undefined))
    }
  }
  return symbols
}

/**
 * 字段声明 → 每个 declarator 一个符号。
 *
 * 范围从声明开头（含类型与修饰符）到该 declarator 结尾：一个字段的初始化器
 * 里发生的调用，落在它的范围内，归属就是这个字段，而不是「字段或静态块」。
 */
function fieldSymbols(declaration) {
  const type = fieldOf(declaration, 'type')?.text.trim() ?? ''
  const symbols = []
  for (const declarator of declaration.namedChildren) {
    if (declarator.type !== 'variable_declarator') continue
    const nameNode = nameNodeOf(declarator)
    if (nameNode === undefined) continue
    const symbol = makeSymbol(declaration, 'field', nameNode.text, type, nameNode)
    symbol.range = { start: pointOf(declaration.startPosition), end: pointOf(declarator.endPosition) }
    symbols.push(symbol)
  }
  return symbols
}

function typeSymbol(node) {
  const name = nameOf(node)
  const symbol = makeSymbol(node, TYPE_KIND[node.type], name, '', nameNodeOf(node))
  const body = fieldOf(node, 'body')
  if (body !== undefined) symbol.children = memberSymbols(body)
  return symbol
}

/**
 * 一棵语法树 → 顶层类型符号（带嵌套成员）。
 *
 * @param {object} root - `tree.rootNode`。
 * @returns {object[]} `DocumentSymbol[]` 形状。
 */
export function symbolsOfTree(root) {
  const symbols = []
  for (const child of root.namedChildren) {
    if (TYPE_NODE_TYPES.has(child.type)) symbols.push(typeSymbol(child))
  }
  return symbols
}

/**
 * 源码 → 目录符号（同步；调用前必须 `await prepareSymbols()` 预热解析器）。
 *
 * @param {string} text - Java 源码。
 * @returns {object[]} `DocumentSymbol[]` 形状（`range` 为 0 基行、UTF-16 列）。
 */
export function symbolsOfSource(text) {
  const tree = parseSourceSync(text)
  try {
    return symbolsOfTree(tree.rootNode)
  } finally {
    tree.delete()
  }
}

/**
 * 源码 → 扁平大纲，每个符号带父级限定名。
 *
 * 宿主只需要「哪一行落在哪个方法里」，扁平结构比递归树好判断：
 * 取包含该行、且范围最小的那个符号即可。
 *
 * @param {string} text - Java 源码。
 * @returns {{ name: string, kind: string, detail: string, parent: string,
 *   startLine: number, endLine: number, startCharacter: number, endCharacter: number }[]}
 *   行与列都是 0 基。
 */
export function flatSymbolsOfSource(text) {
  const flat = []
  const walk = (symbols, parent) => {
    for (const symbol of symbols) {
      const qualified = parent === '' ? symbol.name : `${parent}.${symbol.name}`
      flat.push({
        name: symbol.name,
        kind: symbol.kind,
        detail: symbol.detail,
        parent,
        // 范围含注解/修饰符（`@PostMapping` 在方法签名上一行），归属判断用它；
        // 跳转该落在名字那一行，所以另外给 `selectionLine`。
        startLine: symbol.range.start.line,
        endLine: symbol.range.end.line,
        startCharacter: symbol.range.start.character,
        endCharacter: symbol.range.end.character,
        selectionLine: symbol.selectionRange.start.line,
        selectionCharacter: symbol.selectionRange.start.character,
      })
      walk(symbol.children, qualified)
    }
  }
  walk(symbolsOfSource(text), '')
  return flat
}

/** 预热解析器（wasm 加载一次）。 */
export async function prepareSymbols() {
  await ensureParser()
}

/**
 * 源码 → 目录符号（异步入口，自己预热解析器）。
 *
 * @param {string} text - Java 源码。
 * @returns {Promise<object[]>} `DocumentSymbol[]` 形状。
 */
export async function documentSymbols(text) {
  await ensureParser()
  return symbolsOfSource(text)
}

/**
 * 源码 → 扁平大纲（异步入口，自己预热解析器）。
 *
 * @param {string} text - Java 源码。
 * @returns {Promise<object[]>} 见 `flatSymbolsOfSource`。
 */
export async function flatSymbols(text) {
  await ensureParser()
  return flatSymbolsOfSource(text)
}

export { KIND_ID, TYPE_KIND }
