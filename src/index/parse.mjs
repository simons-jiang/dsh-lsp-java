/**
 * tree-sitter Java 解析与声明抽取。
 *
 * 生产的是“文件记录”：package、imports、类型/成员声明、以及该文件出现过的标识符集合。
 * 位置直接用 tree-sitter 的 `startPosition`/`endPosition`——实测它们已经是 UTF-16 列，
 * 与 LSP 的 `character` 单位一致（`tools/grammar-spike.mjs` 有中文与 emoji 证据）。
 */

import { readFile } from 'node:fs/promises'
import { Parser, Language } from 'web-tree-sitter'

/** 语言 id，用于 LSP 文档同步。 */
export const JAVA_LANGUAGE_ID = 'java'

const MODIFIER_KEYWORDS = new Set([
  'public', 'protected', 'private', 'static', 'final', 'abstract', 'default',
  'synchronized', 'native', 'transient', 'volatile', 'strictfp', 'sealed', 'non-sealed',
])

const TYPE_NODE_KINDS = {
  class_declaration: 'class',
  interface_declaration: 'interface',
  enum_declaration: 'enum',
  record_declaration: 'record',
  annotation_type_declaration: 'annotation',
}

const TYPE_NODE_TYPES = new Set(Object.keys(TYPE_NODE_KINDS))

let parser
let parserPromise

/** 初始化 wasm 解析器（只做一次）。 */
async function parserInstance() {
  if (parser !== undefined) return parser
  if (parserPromise === undefined) {
    parserPromise = (async () => {
      await Parser.init()
      const wasm = new URL('../../vendor/tree-sitter-java.wasm', import.meta.url)
      const language = await Language.load(await readFile(wasm))
      const instance = new Parser()
      instance.setLanguage(language)
      parser = instance
      return instance
    })()
  }
  return parserPromise
}

/** 预热解析器；jar 外部源码用同步 API 时必须先调用。 */
export async function ensureParser() {
  await parserInstance()
}

/** 同步解析；解析器已预热时可用。 */
export function parseSourceSync(text) {
  if (parser === undefined) throw new Error('parser is not initialized; call ensureParser() first')
  return parser.parse(text)
}

/** `{row,column}` → LSP `{line,character}`。 */
export function pointOf(position) {
  return { line: position.row, character: position.column }
}

/** 节点范围 → LSP Range。 */
export function rangeOf(node) {
  return { start: pointOf(node.startPosition), end: pointOf(node.endPosition) }
}

/** 取字段子节点，没有则 undefined。 */
function field(node, name) {
  const child = node.childForFieldName(name)
  return child === null ? undefined : child
}

/** 取指定类型的直接子节点。 */
function childrenOfType(node, type) {
  return node.namedChildren.filter((child) => child.type === type)
}

/** 取指定类型的第一个直接子节点。 */
function childOfType(node, type) {
  return node.namedChildren.find((child) => child.type === type)
}

/** 把 `/** ... *\/` 收成可读文本。 */
export function cleanJavadoc(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('/**')) return ''
  const body = raw.replace(/^\/\*\*/, '').replace(/\*\/$/, '')
  const lines = body.split('\n').map((line) => line.replace(/^\s*\*\s?/, '').trimEnd())
  return lines.join('\n').trim()
}

/** 声明前的 javadoc；只认 `/**` 块注释。 */
function javadocOf(node) {
  let previous = node.previousNamedSibling
  if (previous === null) return ''
  if (previous.type !== 'block_comment' || !previous.text.startsWith('/**')) return ''
  return cleanJavadoc(previous.text)
}

/** 修饰符关键字（跳过注解）。 */
function modifiersOf(node) {
  const modifiers = childOfType(node, 'modifiers')
  if (modifiers === undefined) return []
  const result = []
  for (const child of modifiers.children) {
    if (child.isNamed) continue
    if (MODIFIER_KEYWORDS.has(child.type)) result.push(child.type)
  }
  return result
}

/** 类型参数的简单名。 */
function typeParamsOf(node) {
  const parameters = childOfType(node, 'type_parameters')
  if (parameters === undefined) return []
  return childrenOfType(parameters, 'type_parameter')
    .map((parameter) => parameter.namedChildren.find((child) => child.type === 'type_identifier' || child.type === 'identifier')?.text ?? '')
    .filter((name) => name !== '')
}

/** 判断一个节点是不是类型引用（含泛型、限定名）。 */
function isTypeReference(node) {
  return node.type === 'type_identifier'
    || node.type === 'generic_type'
    || node.type === 'scoped_type_identifier'
    || node.type === 'array_type'
}

/** 从 `extends X` / `implements A, B` / `extends A, B` 节点取类型文本。 */
function typesOfList(node) {
  if (node === undefined) return []
  const list = childOfType(node, 'type_list')
  const source = list === undefined ? node.namedChildren : list.namedChildren
  return source.filter(isTypeReference).map((child) => child.text.trim()).filter((text) => text !== '')
}

/** 父类型：返回 `{ relation, text }` 列表。 */
function superTypesOf(node) {
  const result = []
  const superclass = field(node, 'superclass')
  if (superclass !== undefined) {
    const type = superclass.namedChildren.find(isTypeReference)
    if (type !== undefined) result.push({ relation: 'extends', text: type.text.trim() })
  }
  // tree-sitter-java 把 implements / interface extends 都挂在字段 `interfaces` 上；
  // 节点类型分别是 super_interfaces / extends_interfaces。旧版字段名也一并兼容。
  const lists = [
    field(node, 'interfaces'),
    field(node, 'super_interfaces'),
    field(node, 'extends_interfaces'),
  ].filter((candidate) => candidate !== undefined)
  const seen = new Set()
  for (const list of lists) {
    for (const text of typesOfList(list)) {
      if (seen.has(text)) continue
      seen.add(text)
      result.push({ relation: 'implements', text })
    }
  }
  return result
}

/** 形参列表 → `{ name, type, varargs, nameRange }`。 */
function parametersOf(node) {
  const parameters = field(node, 'parameters')
  if (parameters === undefined) return []
  return parameters.namedChildren
    .filter((child) => child.type === 'formal_parameter' || child.type === 'spread_parameter')
    .map((child) => {
      // spread_parameter 没有 name/type 字段：类型是第一个类型子节点，名字在 variable_declarator 里。
      const declarator = childOfType(child, 'variable_declarator')
      const nameNode = field(child, 'name')
        ?? declarator?.childForFieldName('name')
        ?? child.namedChildren.find((candidate) => candidate.type === 'identifier')
      const typeNode = field(child, 'type')
        ?? child.namedChildren.find((candidate) => candidate !== declarator && (
          candidate.type.endsWith('_type')
          || candidate.type === 'type_identifier'
          || candidate.type === 'generic_type'
          || candidate.type === 'scoped_type_identifier'
          || candidate.type === 'array_type'
        ))
      return {
        name: nameNode?.text ?? '',
        type: typeNode?.text.trim() ?? '',
        varargs: child.type === 'spread_parameter',
        nameRange: nameNode === undefined ? undefined : rangeOf(nameNode),
      }
    })
    .filter((parameter) => parameter.name !== '')
}

/** 一个成员声明的公共部分。 */
function baseMember(node, kind) {
  const nameNode = field(node, 'name')
  if (nameNode === undefined) return undefined
  return {
    kind,
    name: nameNode.text,
    mods: modifiersOf(node),
    javadoc: javadocOf(node),
    range: rangeOf(node),
    nameRange: rangeOf(nameNode),
    nameIndex: nameNode.startIndex,
  }
}

/** 方法 / 注解元素。 */
function methodMember(node, isAnnotationElement) {
  const member = baseMember(node, 'method')
  if (member === undefined) return undefined
  const typeNode = field(node, 'type')
  const params = parametersOf(node)
  const body = field(node, 'body')
  const throwsNode = childOfType(node, 'throws')
  member.type = typeNode?.text.trim() ?? ''
  member.params = params
  member.arity = params.length
  member.varargs = params.some((parameter) => parameter.varargs)
  member.hasBody = body !== undefined
  member.throws = throwsNode === undefined
    ? []
    : throwsNode.namedChildren.filter(isTypeReference).map((child) => child.text.trim())
  member.typeParams = typeParamsOf(node)
  member.annotationElement = isAnnotationElement === true
  return member
}

/** 构造器。 */
function constructorMember(node) {
  const member = baseMember(node, 'constructor')
  if (member === undefined) return undefined
  const params = parametersOf(node)
  member.type = ''
  member.params = params
  member.arity = params.length
  member.varargs = params.some((parameter) => parameter.varargs)
  member.hasBody = field(node, 'body') !== undefined
  member.throws = []
  member.typeParams = typeParamsOf(node)
  return member
}

/** 字段声明：一个声明可能带多个 declarator。 */
function fieldMembers(node) {
  const typeNode = field(node, 'type')
  const type = typeNode?.text.trim() ?? ''
  const declarators = childrenOfType(node, 'variable_declarator')
  const result = []
  for (const declarator of declarators) {
    const nameNode = field(declarator, 'name')
    if (nameNode === undefined) continue
    result.push({
      kind: 'field',
      name: nameNode.text,
      mods: modifiersOf(node),
      javadoc: javadocOf(node),
      range: rangeOf(node),
      nameRange: rangeOf(nameNode),
      nameIndex: nameNode.startIndex,
      type,
      params: [],
      arity: 0,
      varargs: false,
      hasBody: false,
      throws: [],
      typeParams: [],
    })
  }
  return result
}

/** 枚举常量。 */
function enumConstantMember(node) {
  const member = baseMember(node, 'enumConstant')
  if (member === undefined) return undefined
  member.type = ''
  member.params = []
  member.arity = 0
  member.varargs = false
  member.hasBody = false
  member.throws = []
  member.typeParams = []
  return member
}

/** record 的组件：既是构造参数，也是访问器的来源。 */
function recordComponents(node) {
  const parameters = field(node, 'parameters')
  if (parameters === undefined) return []
  return parameters.namedChildren
    .filter((child) => child.type === 'formal_parameter')
    .map((child) => {
      const nameNode = field(child, 'name')
      const typeNode = field(child, 'type')
      return {
        name: nameNode?.text ?? '',
        type: typeNode?.text.trim() ?? '',
        nameRange: nameNode === undefined ? undefined : rangeOf(nameNode),
      }
    })
    .filter((component) => component.name !== '')
}

/**
 * 抽取一个类型声明及其成员；嵌套类型由调用方递归收集。
 *
 * @param {object} node - tree-sitter 类型声明节点。
 * @param {string} filePath - 工作区相对 POSIX 路径。
 * @param {string} ownerFqn - 外层类型 FQN；顶层为空串。
 * @param {string} packageName - 包名。
 * @returns {{ type: object, nested: object[] }}
 */
function extractType(node, filePath, ownerFqn, packageName) {
  const nameNode = field(node, 'name')
  const name = nameNode?.text ?? ''
  const kind = TYPE_NODE_KINDS[node.type]
  const parentPrefix = ownerFqn !== '' ? ownerFqn : (packageName !== '' ? packageName : '')
  const fqn = parentPrefix === '' ? name : `${parentPrefix}.${name}`
  const type = {
    fqn,
    name,
    kind,
    file: filePath,
    ownerFqn,
    mods: modifiersOf(node),
    typeParams: typeParamsOf(node),
    superTypes: superTypesOf(node),
    javadoc: javadocOf(node),
    range: rangeOf(node),
    nameRange: nameNode === undefined ? rangeOf(node) : rangeOf(nameNode),
    members: [],
    components: kind === 'record' ? recordComponents(node) : [],
  }

  const body = field(node, 'body')
  const nested = []
  if (body !== undefined) {
    collectMembers(body, type, nested, fqn, filePath, packageName)
  }
  return { type, nested }
}

/** 从 class/interface/enum/annotation body 收集成员与嵌套类型。 */
function collectMembers(body, type, nested, ownerFqn, filePath, packageName) {
  for (const child of body.namedChildren) {
    if (TYPE_NODE_TYPES.has(child.type)) {
      nested.push(extractType(child, filePath, ownerFqn, packageName))
      continue
    }
    if (child.type === 'enum_body_declarations') {
      collectMembers(child, type, nested, ownerFqn, filePath, packageName)
      continue
    }
    if (child.type === 'enum_constant') {
      const member = enumConstantMember(child)
      if (member !== undefined) type.members.push(member)
      continue
    }
    if (child.type === 'method_declaration') {
      const member = methodMember(child, false)
      if (member !== undefined) type.members.push(member)
      continue
    }
    if (child.type === 'annotation_type_element_declaration') {
      const member = methodMember(child, true)
      if (member !== undefined) type.members.push(member)
      continue
    }
    if (child.type === 'constructor_declaration') {
      const member = constructorMember(child)
      if (member !== undefined) type.members.push(member)
      continue
    }
    if (child.type === 'field_declaration') {
      type.members.push(...fieldMembers(child))
    }
  }
}

/** 收集文件内全部标识符，用于“名称 → 文件”候选集。 */
function collectNames(root) {
  const names = new Set()
  const stack = [root]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node.type === 'identifier' || node.type === 'type_identifier') {
      if (node.text !== '') names.add(node.text)
    }
    for (const child of node.children) stack.push(child)
  }
  return [...names].sort()
}

/** 解析 import 声明。 */
function importOf(node) {
  const match = /^import\s+(static\s+)?([\w$]+(?:\.[\w$]+)*?)(\.\*)?\s*;/.exec(node.text)
  if (match === null) return undefined
  const isStatic = match[1] !== undefined
  const fqn = match[2]
  const wildcard = match[3] !== undefined
  const segments = fqn.split('.')
  return {
    fqn,
    simple: wildcard ? (segments[segments.length - 1] ?? '') : segments[segments.length - 1],
    owner: isStatic && !wildcard ? segments.slice(0, -1).join('.') : '',
    isStatic,
    wildcard,
  }
}

/** 包名。 */
function packageOf(root) {
  const declaration = childOfType(root, 'package_declaration')
  if (declaration === undefined) return ''
  const nameNode = declaration.namedChildren.find((child) => child.type === 'scoped_identifier' || child.type === 'identifier')
  return nameNode?.text.trim() ?? ''
}

/**
 * 解析一段 Java 源码，返回语法树。
 *
 * @param {string} text
 */
export async function parseSource(text) {
  const instance = await parserInstance()
  return instance.parse(text)
}

/** 从语法树抽取文件记录（不拥有树的生命周期）。 */
function extractRecordFromTree(root, filePath) {
  const packageName = packageOf(root)
  const imports = []
  for (const child of root.namedChildren) {
    if (child.type !== 'import_declaration') continue
    const entry = importOf(child)
    if (entry !== undefined) imports.push(entry)
  }

  const types = []
  const pending = []
  for (const child of root.namedChildren) {
    if (!TYPE_NODE_TYPES.has(child.type)) continue
    pending.push(extractType(child, filePath, '', packageName))
  }
  while (pending.length > 0) {
    const current = pending.shift()
    types.push(current.type)
    for (const nested of current.nested) {
      // nested 是 extractType 的返回值，需要压回队列继续展开。
      pending.push(nested)
    }
  }

  return {
    path: filePath,
    package: packageName,
    imports,
    types,
    names: collectNames(root),
  }
}

/**
 * 抽取一个文件的记录。
 *
 * @param {string} text - 源码。
 * @param {string} filePath - 工作区相对 POSIX 路径。
 * @param {{ tree?: object }} [options] - 传入已解析的树可避免重复解析。
 * @returns {Promise<object>} FileRecord。
 */
export async function extractFile(text, filePath, options = {}) {
  const tree = options.tree ?? await parseSource(text)
  const record = extractRecordFromTree(tree.rootNode, filePath)
  if (options.tree === undefined) tree.delete()
  return record
}

/** 同步抽取；jar 外部源码用。 */
export function extractFileSync(text, filePath) {
  const tree = parseSourceSync(text)
  try {
    return extractRecordFromTree(tree.rootNode, filePath)
  } finally {
    tree.delete()
  }
}

export { field, childrenOfType, childOfType, TYPE_NODE_TYPES }
