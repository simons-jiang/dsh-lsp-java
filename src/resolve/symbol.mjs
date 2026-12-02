/**
 * 光标处符号识别：把 LSP 位置变成 `{ kind, name, node, receiver, argCount }`。
 *
 * 只认“名字”所在的位置；落在参数、字面量或 `(` 上时返回 undefined，避免把一次调用
 * 误当成它内部的某个实参。
 */

import { nodeContains } from './context.mjs'
import { TYPE_NODE_TYPES } from '../index/parse.mjs'

const TYPE_REFERENCE_PARENTS = new Set([
  'superclass', 'super_interfaces', 'extends_interfaces', 'type_parameter', 'type_arguments',
  'class_literal', 'cast_expression', 'instanceof_expression', 'generic_type',
  'scoped_type_identifier', 'array_type', 'wildcard', 'type_bound',
])

/** 父节点里指定字段的子节点，且包含光标。 */
function fieldAt(parent, name, position) {
  const child = parent.childForFieldName(name)
  return child !== null && nodeContains(child, position) ? child : undefined
}

/** 在 scoped_identifier 里找光标所在的那一段。 */
function segmentAt(node, position) {
  for (const child of node.namedChildren) {
    if (child.type === 'identifier' || child.type === 'type_identifier') {
      if (nodeContains(child, position)) return child
    } else if (child.namedChildren.length > 0) {
      const nested = segmentAt(child, position)
      if (nested !== undefined) return nested
    }
  }
  return undefined
}

/** 判断节点是否在某个祖先类型里。 */
function hasAncestorOfType(node, types) {
  let current = node.parent
  while (current !== null) {
    if (types.has(current.type)) return current
    current = current.parent
  }
  return undefined
}

/** 方法调用 / 字段访问 / 构造调用的接收者与实参个数。 */
function callShape(parent) {
  if (parent.type === 'method_invocation') {
    const argumentsNode = parent.childForFieldName('arguments')
    return {
      receiver: parent.childForFieldName('object') ?? undefined,
      argCount: argumentsNode === null ? 0 : argumentsNode.namedChildCount,
    }
  }
  if (parent.type === 'field_access') {
    return { receiver: parent.childForFieldName('object') ?? undefined, argCount: 0 }
  }
  if (parent.type === 'method_reference') {
    return {
      receiver: parent.childForFieldName('object') ?? parent.childForFieldName('type') ?? undefined,
      argCount: 0,
    }
  }
  if (parent.type === 'object_creation_expression') {
    const argumentsNode = parent.childForFieldName('arguments')
    return {
      receiver: undefined,
      argCount: argumentsNode === null ? 0 : argumentsNode.namedChildCount,
    }
  }
  return { receiver: undefined, argCount: 0 }
}

/** 声明类符号的 kind。 */
function declarationKind(node, parent) {
  if (parent === null) return undefined
  if (parent.type === 'method_declaration' && parent.childForFieldName('name')?.equals(node)) return 'methodDeclaration'
  if (parent.type === 'constructor_declaration' && parent.childForFieldName('name')?.equals(node)) return 'constructorDeclaration'
  if (parent.type === 'annotation_type_element_declaration' && parent.childForFieldName('name')?.equals(node)) return 'methodDeclaration'
  if (parent.type === 'enum_constant' && parent.childForFieldName('name')?.equals(node)) return 'enumConstantDeclaration'
  if (TYPE_NODE_TYPES.has(parent.type) && parent.childForFieldName('name')?.equals(node)) return 'typeDeclaration'
  if (parent.type === 'field_declaration') {
    const declarator = parent.namedChildren.find((child) => child.type === 'variable_declarator')
    return declarator?.childForFieldName('name')?.equals(node) === true ? 'fieldDeclaration' : undefined
  }
  if (parent.type === 'variable_declarator') {
    if (parent.childForFieldName('name')?.equals(node)) {
      const owner = hasAncestorOfType(parent, new Set(['field_declaration']))
      return owner === undefined ? 'localDeclaration' : 'fieldDeclaration'
    }
  }
  if (parent.type === 'formal_parameter' || parent.type === 'catch_formal_parameter') {
    return parent.childForFieldName('name')?.equals(node) === true ? 'parameterDeclaration' : undefined
  }
  if (parent.type === 'spread_parameter') {
    const declarator = parent.namedChildren.find((child) => child.type === 'variable_declarator')
    return declarator?.childForFieldName('name')?.equals(node) === true ? 'parameterDeclaration' : undefined
  }
  return undefined
}

/**
 * 识别光标处符号。
 *
 * @param {import('./context.mjs').FileContext} context
 * @param {{ line: number, character: number }} position
 * @returns {object|undefined}
 */
export function symbolAt(context, position) {
  let node = context.nodeAt(position)
  if (node === null) return undefined

  // 单字符符号（`x()`、`A`）上，UI 的 start+1 会落到符号之后的 `(` 上；
  // 当前位置不是名字时回看一格，避免整条查询失效。
  if (node.type !== 'identifier' && node.type !== 'type_identifier') {
    const previous = context.nodeAt({
      line: position.line,
      character: Math.max(0, position.character - 1),
    })
    if (previous !== null && (previous.type === 'identifier' || previous.type === 'type_identifier')) {
      node = previous
    }
  }

  // 光标可能落在调用/字段访问/构造表达式的非名字部分；只在确实落在名字上时才取字段。
  const parent = node.parent
  if (parent !== null) {
    if (parent.type === 'method_invocation') {
      const name = parent.childForFieldName('name')
      if (name !== null && nodeContains(name, position)) node = name
    } else if (parent.type === 'field_access') {
      const field = parent.childForFieldName('field')
      if (field !== null && nodeContains(field, position)) node = field
    } else if (parent.type === 'object_creation_expression' || parent.type === 'method_reference'
      || parent.type === 'marker_annotation' || parent.type === 'annotation') {
      const name = parent.childForFieldName('name')
      if (name !== null && nodeContains(name, position)) node = name
    }
  }

  if (node.type === 'scoped_identifier' || node.type === 'scoped_type_identifier') {
    node = segmentAt(node, position)
    if (node === undefined) return undefined
  }

  if (node.type !== 'identifier' && node.type !== 'type_identifier') return undefined

  const owner = node.parent
  if (owner === null) return undefined
  const name = node.text
  if (name === '') return undefined

  // import：整条 import 文本决定 static / wildcard。
  const importNode = hasAncestorOfType(node, new Set(['import_declaration']))
  if (importNode !== undefined) {
    return { name, node, kind: 'import', importNode, isDeclaration: false }
  }

  // 包声明里的段不解析。
  if (hasAncestorOfType(node, new Set(['package_declaration'])) !== undefined) return undefined

  const declaration = declarationKind(node, owner)
  if (declaration !== undefined) {
    return {
      name,
      node,
      kind: declaration,
      isDeclaration: true,
      enclosingTypeFqn: context.enclosingTypeFqn(node),
    }
  }

  if (owner.type === 'method_invocation' && owner.childForFieldName('name')?.equals(node)) {
    const shape = callShape(owner)
    return {
      name,
      node,
      kind: 'methodCall',
      callNode: owner,
      receiver: shape.receiver,
      argCount: shape.argCount,
      isDeclaration: false,
      enclosingTypeFqn: context.enclosingTypeFqn(node),
    }
  }

  if (owner.type === 'field_access' && owner.childForFieldName('field')?.equals(node)) {
    const shape = callShape(owner)
    return {
      name,
      node,
      kind: 'fieldAccess',
      accessNode: owner,
      receiver: shape.receiver,
      isDeclaration: false,
      enclosingTypeFqn: context.enclosingTypeFqn(node),
    }
  }

  if (owner.type === 'method_reference' && owner.childForFieldName('name')?.equals(node)) {
    const shape = callShape(owner)
    return {
      name,
      node,
      kind: 'methodReference',
      callNode: owner,
      receiver: shape.receiver,
      argCount: 0,
      arityUnknown: true,
      isDeclaration: false,
      enclosingTypeFqn: context.enclosingTypeFqn(node),
    }
  }

  if (owner.type === 'method_reference') {
    const type = owner.childForFieldName('type')
    if (type !== null && nodeContains(type, position)) {
      return {
        name,
        node,
        kind: 'typeReference',
        isDeclaration: false,
        enclosingTypeFqn: context.enclosingTypeFqn(node),
      }
    }
    const object = owner.childForFieldName('object')
    if (object !== null && nodeContains(object, position)) {
      return {
        name,
        node,
        kind: 'variable',
        isDeclaration: false,
        enclosingTypeFqn: context.enclosingTypeFqn(node),
      }
    }
  }

  if (owner.type === 'object_creation_expression') {
    const type = owner.childForFieldName('type')
    if (type !== null && nodeContains(type, position)) {
      return {
        name,
        node,
        kind: 'constructorCall',
        callNode: owner,
        argCount: callShape(owner).argCount,
        isDeclaration: false,
        enclosingTypeFqn: context.enclosingTypeFqn(node),
      }
    }
  }

  if (owner.type === 'marker_annotation' || owner.type === 'annotation') {
    return {
      name,
      node,
      kind: 'annotation',
      callNode: owner,
      isDeclaration: false,
      enclosingTypeFqn: context.enclosingTypeFqn(node),
    }
  }

  if (owner.type === 'element_value_pair') {
    const annotation = hasAncestorOfType(owner, new Set(['annotation']))
    return {
      name,
      node,
      kind: 'annotationAttribute',
      callNode: owner,
      annotationNode: annotation,
      isDeclaration: false,
      enclosingTypeFqn: context.enclosingTypeFqn(node),
    }
  }

  // 类型引用：泛型/限定名/数组/强转/instanceof/class literal 等。
  if (node.type === 'type_identifier') {
    return {
      name,
      node,
      kind: 'typeReference',
      isDeclaration: false,
      enclosingTypeFqn: context.enclosingTypeFqn(node),
    }
  }
  const typeOwner = hasAncestorOfType(node, TYPE_REFERENCE_PARENTS)
  if (typeOwner !== undefined) {
    return {
      name,
      node,
      kind: 'typeReference',
      isDeclaration: false,
      enclosingTypeFqn: context.enclosingTypeFqn(node),
    }
  }

  return {
    name,
    node,
    kind: 'variable',
    isDeclaration: false,
    enclosingTypeFqn: context.enclosingTypeFqn(node),
  }
}
