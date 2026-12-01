/**
 * 定义解析：符号 → 声明位置。
 *
 * 精度优先：接收者类型解析不出来时不做全局同名猜测（除非工作区内恰好只有一个同名方法），
 * 让 UI 的文本兜底接手，而不是把用户带到无关文件。
 */

import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fromPosix } from '../paths.mjs'
import { TYPE_NODE_TYPES } from '../index/parse.mjs'
import {
  baseTypeText,
  isSubtype,
  lightContext,
  resolveTypeName,
  subtypeClosure,
  supertypesOf,
  typeArguments,
} from './types.mjs'
import { symbolAt } from './symbol.mjs'

/** FQN → 第一个类型声明。 */
function typeDeclOf(index, fqn) {
  return (index.maps.typesByFqn.get(fqn) ?? [])[0]
}

/** 节点所在类型的声明。 */
export function enclosingTypeDecl(index, context, node) {
  const fqn = context.enclosingTypeFqn(node)
  return typeDeclOf(index, fqn) ?? context.typeByFqn(fqn)
}

/** 接收者/返回值类型引用：`{ text, context, isType }`。 */
function typeDeclForTypeRef(index, ref) {
  if (ref === undefined) return undefined
  return resolveTypeCandidates(index, ref.context, ref.text)[0]
}

/** 类型候选：工作区优先，找不到时查 Maven source jar。 */
export function resolveTypeCandidates(index, context, text) {
  const resolved = resolveTypeName(index, context, text)
  if (resolved.candidates.length > 0) return resolved.candidates
  if (resolved.externalFqn !== undefined && typeof index.externalType === 'function') {
    const external = index.externalType(resolved.externalFqn)
    if (external !== undefined) return [external]
  }
  return []
}

/** 类型声明所在的文件上下文（工作区或外部源码）。 */
function contextForType(index, type) {
  return lightContext(type?.record ?? index.maps.fileByPath.get(type?.file))
}

/** 一个成员是否匹配给定实参个数（varargs 允许更多）。 */
export function arityMatches(member, arity) {
  if (arity === undefined) return true
  const fixed = (member.params?.length ?? 0) - (member.varargs === true ? 1 : 0)
  return member.varargs === true ? arity >= fixed : arity === (member.params?.length ?? 0)
}

/** 在当前类型层级里找方法；按层返回，先找到的一层优先。 */
export function findMethods(index, typeDecl, name, arity) {
  const visited = new Set()
  function walk(current) {
    if (current === undefined || visited.has(current.fqn)) return []
    visited.add(current.fqn)
    const local = (current.members ?? [])
      .filter((member) => member.kind === 'method' && member.name === name && arityMatches(member, arity))
      .map((member) => ({ type: current, member }))
    if (local.length > 0) return local
    const results = []
    for (const parent of supertypesOf(index, current)) {
      const parentDecl = parent.external === true
        ? (typeof index.externalType === 'function' ? index.externalType(parent.fqn) : undefined)
        : typeDeclOf(index, parent.fqn)
      if (parentDecl !== undefined) results.push(...walk(parentDecl))
    }
    return results
  }
  return walk(typeDecl)
}

/** 在当前类型层级里找字段（含 record 组件）。 */
export function findField(index, typeDecl, name) {
  const visited = new Set()
  function walk(current) {
    if (current === undefined || visited.has(current.fqn)) return undefined
    visited.add(current.fqn)
    const field = (current.members ?? []).find((member) => member.kind === 'field' && member.name === name)
    if (field !== undefined) return { type: current, member: field }
    const component = (current.components ?? []).find((entry) => entry.name === name)
    if (component !== undefined) return { type: current, member: { ...component, kind: 'component', mods: [] } }
    for (const parent of supertypesOf(index, current)) {
      const parentDecl = parent.external === true
        ? (typeof index.externalType === 'function' ? index.externalType(parent.fqn) : undefined)
        : typeDeclOf(index, parent.fqn)
      const found = walk(parentDecl)
      if (found !== undefined) return found
    }
    return undefined
  }
  return walk(typeDecl)
}

/** 枚举常量。 */
function findEnumConstant(index, typeDecl, name) {
  const constant = (typeDecl.members ?? []).find((member) => member.kind === 'enumConstant' && member.name === name)
  return constant === undefined ? undefined : { type: typeDecl, member: constant }
}

/** JavaBeans 访问器名 → 属性名；不是访问器返回 undefined。 */
export function accessorProperty(name) {
  const match = /^(get|set|is)([A-Z_$][\w$]*)$/.exec(name)
  if (match === null) return undefined
  const rest = match[2]
  if (rest.length >= 2 && rest[0] === rest[0].toUpperCase() && rest[1] === rest[1].toUpperCase()) return rest
  return rest[0].toLowerCase() + rest.slice(1)
}

/** Lombok 访问器 → 字段/record 组件。 */
function accessorField(index, typeDecl, methodName) {
  const property = accessorProperty(methodName)
  if (property === undefined) return undefined
  return findField(index, typeDecl, property)
}

/** 光标处最近的局部变量/参数声明。 */
function localDeclarationAt(context, node, name, position) {
  let current = node
  while (current.parent !== null) {
    const parent = current.parent
    if (parent.type === 'method_declaration' || parent.type === 'constructor_declaration') {
      const parameters = parent.childForFieldName('parameters')
      if (parameters !== null) {
        const match = parameters.namedChildren.find((child) => {
          if (child.type !== 'formal_parameter' && child.type !== 'spread_parameter') return false
          return child.childForFieldName('name')?.text === name
        })
        if (match !== undefined) {
          return {
            kind: 'parameter',
            name,
            typeText: match.childForFieldName('type')?.text ?? '',
            node: match,
            nameNode: match.childForFieldName('name') ?? match,
          }
        }
      }
    }
    if (parent.type === 'lambda_expression') {
      const parameters = parent.childForFieldName('parameters')
      if (parameters !== null && parameters.type === 'identifier' && parameters.text === name) {
        return { kind: 'parameter', name, typeText: '', node: parameters, nameNode: parameters }
      }
      if (parameters !== null) {
        for (const child of parameters.namedChildren) {
          if (child.text === name) {
            return { kind: 'parameter', name, typeText: '', node: child, nameNode: child }
          }
          if (child.type === 'formal_parameter' && child.childForFieldName('name')?.text === name) {
            return { kind: 'parameter', name, typeText: child.childForFieldName('type')?.text ?? '', node: child, nameNode: child.childForFieldName('name') ?? child }
          }
        }
      }
    }
    if (parent.type === 'block') {
      for (const child of parent.namedChildren) {
        if (child.equals(current)) break
        if (child.type !== 'local_variable_declaration') continue
        const typeText = child.childForFieldName('type')?.text ?? ''
        for (const declarator of child.namedChildren) {
          if (declarator.type !== 'variable_declarator') continue
          const nameNode = declarator.childForFieldName('name')
          if (nameNode?.text === name) {
            return { kind: 'local', name, typeText, node: declarator, nameNode }
          }
        }
      }
    }
    if (parent.type === 'for_statement') {
      const init = parent.childForFieldName('init')
      if (init !== null && init.type === 'local_variable_declaration') {
        const typeText = init.childForFieldName('type')?.text ?? ''
        for (const declarator of init.namedChildren) {
          if (declarator.type !== 'variable_declarator') continue
          const nameNode = declarator.childForFieldName('name')
          if (nameNode?.text === name) return { kind: 'local', name, typeText, node: declarator, nameNode }
        }
      }
    }
    if (parent.type === 'enhanced_for_statement') {
      const nameNode = parent.childForFieldName('name')
      if (nameNode?.text === name) {
        return { kind: 'local', name, typeText: parent.childForFieldName('type')?.text ?? '', node: parent, nameNode }
      }
    }
    if (parent.type === 'catch_clause') {
      const parameter = parent.namedChildren.find((child) => child.type === 'catch_formal_parameter')
      const nameNode = parameter?.childForFieldName('name')
      if (nameNode?.text === name) {
        return { kind: 'parameter', name, typeText: parameter.childForFieldName('type')?.text ?? '', node: parameter, nameNode }
      }
    }
    if (TYPE_NODE_TYPES.has(parent.type) || parent.type === 'class_body' || parent.type === 'interface_body') break
    current = parent
  }
  return undefined
}

/** `var` 的初始化表达式推断。 */
function inferredTypeText(index, context, declarator) {
  const value = declarator.childForFieldName('value')
  if (value === null) return ''
  const ref = receiverTypeRef(index, context, value, { line: value.startPosition.row, character: value.startPosition.column })
  return ref?.text ?? ''
}

/** 当前文件里某个局部/参数的声明类型文本。 */
function localTypeText(index, context, node, name) {
  const declaration = localDeclarationAt(context, node, name, { line: node.startPosition.row, character: node.startPosition.column })
  if (declaration === undefined) return undefined
  if (declaration.typeText === 'var') {
    return { declaration, typeText: inferredTypeText(index, context, declaration.node) }
  }
  return { declaration, typeText: declaration.typeText }
}

/** 常见 JDK 容器：`List<Order>.get(0)` 的返回类型是 Order。 */
function containerElementType(receiver, methodName) {
  if (receiver === undefined || receiver.isType === true) return undefined
  const base = baseTypeText(receiver.text)
  const args = typeArguments(receiver.text)
  if (args.length === 0) return undefined
  const element = args[0]
  if (base === 'Stream' && (methodName === 'findFirst' || methodName === 'findAny')) {
    return { text: `Optional<${element}>`, context: receiver.context }
  }
  if (base === 'Optional' && (methodName === 'get' || methodName === 'orElse' || methodName === 'orElseGet' || methodName === 'orElseThrow')) {
    return { text: element, context: receiver.context }
  }
  if (['List', 'ArrayList', 'LinkedList', 'Set', 'HashSet', 'LinkedHashSet', 'TreeSet', 'Collection',
    'Queue', 'Deque', 'ArrayDeque', 'Iterable', 'Iterator'].includes(base)) {
    if (methodName === 'stream') return { text: `Stream<${element}>`, context: receiver.context }
    if (methodName === 'iterator') return { text: `Iterator<${element}>`, context: receiver.context }
    if (['get', 'getFirst', 'getLast', 'element', 'peek', 'poll', 'pop', 'next'].includes(methodName)) {
      return { text: element, context: receiver.context }
    }
  }
  if (['Map', 'HashMap', 'LinkedHashMap', 'TreeMap', 'ConcurrentHashMap'].includes(base) && args.length >= 2) {
    if (methodName === 'get' || methodName === 'remove' || methodName === 'put' || methodName === 'getOrDefault' || methodName === 'computeIfAbsent') {
      return { text: args[1], context: receiver.context }
    }
    if (methodName === 'keySet') return { text: `Set<${args[0]}>`, context: receiver.context }
    if (methodName === 'values') return { text: `Collection<${args[1]}>`, context: receiver.context }
  }
  return undefined
}

/**
 * 表达式 → 接收者类型引用；解析不出来返回 undefined。
 *
 * `isType` 表示这个引用是类名（静态调用），而不是某个实例。
 */
export function receiverTypeRef(index, context, expression, position, depth = 0) {
  if (expression === undefined || expression === null || depth > 4) return undefined
  switch (expression.type) {
    case 'this': {
      const fqn = context.enclosingTypeFqn(expression)
      return fqn === '' ? undefined : { text: fqn, context, isType: true }
    }
    case 'super': {
      const enclosing = enclosingTypeDecl(index, context, expression)
      if (enclosing === undefined) return undefined
      const parent = supertypesOf(index, enclosing).find((entry) => entry.external !== true)
      return parent === undefined ? undefined : { text: parent.fqn, context, isType: true }
    }
    case 'identifier': {
      // 字段/局部优先，类名其次；这样 `Foo.bar()` 里 Foo 是字段或类都能处理。
      const local = localTypeText(index, context, expression, expression.text)
      if (local?.typeText !== undefined && local.typeText !== '') return { text: local.typeText, context }
      const enclosing = enclosingTypeDecl(index, context, expression)
      if (enclosing !== undefined) {
        const field = findField(index, enclosing, expression.text)
        if (field !== undefined) {
          return { text: field.member.type, context: contextForType(index, field.type), isType: false }
        }
      }
      const type = resolveTypeName(index, context, expression.text)
      if (type.candidates.length > 0) return { text: type.candidates[0].fqn, context, isType: true }
      if (type.externalFqn !== undefined && typeof index.externalType === 'function') {
        const external = index.externalType(type.externalFqn)
        if (external !== undefined) return { text: external.fqn, context, isType: true }
      }
      return undefined
    }
    case 'field_access': {
      const receiver = receiverTypeRef(index, context, expression.childForFieldName('object') ?? undefined, position, depth + 1)
      const fieldName = expression.childForFieldName('field')?.text ?? ''
      const receiverDecl = typeDeclForTypeRef(index, receiver)
      if (receiverDecl === undefined) return undefined
      const field = findField(index, receiverDecl, fieldName)
      if (field === undefined) return undefined
      return { text: field.member.type, context: contextForType(index, field.type), isType: false }
    }
    case 'method_invocation': {
      const receiverExpression = expression.childForFieldName('object')
      const receiverRef = receiverTypeRef(index, context, receiverExpression ?? undefined, position, depth + 1)
      const container = containerElementType(receiverRef, expression.childForFieldName('name')?.text ?? '')
      if (container !== undefined) return container
      const call = resolveCallAtNode(index, context, expression, position, depth + 1)
      const first = call.methods[0]
      if (first !== undefined) {
        return { text: first.member.type, context: contextForType(index, first.type), isType: false }
      }
      if (call.accessor !== undefined) {
        return { text: call.accessor.member.type, context: contextForType(index, call.accessor.type), isType: false }
      }
      return undefined
    }
    case 'object_creation_expression': {
      const type = expression.childForFieldName('type')
      return type === null ? undefined : { text: type.text, context }
    }
    case 'cast_expression': {
      const type = expression.childForFieldName('type')
      return type === null ? undefined : { text: type.text, context }
    }
    case 'array_access': {
      const array = expression.childForFieldName('array')
      const inner = receiverTypeRef(index, context, array ?? undefined, position, depth + 1)
      return inner === undefined ? undefined : { text: inner.text.replace(/\[\s*\]$/, ''), context: inner.context }
    }
    case 'parenthesized_expression': {
      return receiverTypeRef(index, context, expression.namedChildren[0], position, depth + 1)
    }
    case 'string_literal':
      return { text: 'String', context }
    case 'decimal_integer_literal':
      return { text: 'int', context }
    case 'decimal_floating_point_literal':
      return { text: 'double', context }
    case 'true':
    case 'false':
      return { text: 'boolean', context }
    case 'character_literal':
      return { text: 'char', context }
    default:
      return undefined
  }
}

/** 静态 import 的 owner 类型候选。 */
function staticImportOwners(index, context, name) {
  const owners = []
  for (const entry of context.imports ?? []) {
    if (!entry.isStatic) continue
    if (!entry.wildcard && entry.simple !== name) continue
    const ownerText = entry.wildcard ? entry.fqn : entry.owner
    for (const type of resolveTypeName(index, context, ownerText).candidates) owners.push(type)
  }
  return owners
}

/** 解析一次调用：方法候选 + 访问器字段兜底。 */
export function resolveCall(index, context, symbol, position, depth = 0) {
  const methods = []
  let accessor
  const arity = symbol.arityUnknown === true ? undefined : symbol.argCount
  const add = (found) => {
    for (const entry of found) {
      if (!methods.some((existing) => existing.type.fqn === entry.type.fqn && existing.member.nameRange.start.line === entry.member.nameRange.start.line)) methods.push(entry)
    }
  }

  if (symbol.receiver !== undefined) {
    const receiver = receiverTypeRef(index, context, symbol.receiver, position, depth + 1)
    const receiverDecl = typeDeclForTypeRef(index, receiver)
    if (receiverDecl !== undefined) {
      add(findMethods(index, receiverDecl, symbol.name, arity))
      if (methods.length === 0) accessor = accessorField(index, receiverDecl, symbol.name)
      if (methods.length === 0 && accessor === undefined && arity === 0) {
        const component = (receiverDecl.components ?? []).find((entry) => entry.name === symbol.name)
        if (component !== undefined) accessor = { type: receiverDecl, member: { ...component, kind: 'component', mods: [] } }
      }
    }
  } else {
    const enclosing = enclosingTypeDecl(index, context, symbol.node ?? context.nodeAt(position))
    if (enclosing !== undefined) {
      add(findMethods(index, enclosing, symbol.name, arity))
      if (methods.length === 0) accessor = accessorField(index, enclosing, symbol.name)
    }
    if (methods.length === 0 && accessor === undefined) {
      for (const owner of staticImportOwners(index, context, symbol.name)) {
        add(findMethods(index, owner, symbol.name, arity))
        if (methods.length === 0) accessor = accessorField(index, owner, symbol.name)
        if (methods.length > 0 || accessor !== undefined) break
      }
    }
    if (methods.length === 0 && accessor === undefined) {
      const global = (index.maps.methodsByName.get(symbol.name) ?? [])
        .filter((entry) => arityMatches(entry.member, arity))
      if (global.length === 1) add(global)
    }
  }
  return { methods, accessor }
}

/** 从 method_invocation 节点构造并解析调用。 */
export function resolveCallAtNode(index, context, invocation, position, depth = 0) {
  const nameNode = invocation.childForFieldName('name')
  if (nameNode === null) return { methods: [], accessor: undefined }
  const argumentsNode = invocation.childForFieldName('arguments')
  return resolveCall(index, context, {
    name: nameNode.text,
    receiver: invocation.childForFieldName('object') ?? undefined,
    argCount: argumentsNode === null ? 0 : argumentsNode.namedChildCount,
    node: nameNode,
  }, position, depth)
}

/** 生成一个位置。 */
function locationOf(context, file, range) {
  const absolute = isAbsolute(file) ? file : fromPosix(context.rootPath, file)
  return {
    uri: pathToFileURL(absolute).href,
    range,
  }
}

/** 去重并按文件/行排序。 */
function dedupeLocations(locations) {
  const seen = new Set()
  const result = []
  for (const location of locations) {
    const key = `${location.uri}|${location.range.start.line}|${location.range.start.character}|${location.range.end.line}|${location.range.end.character}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(location)
  }
  result.sort((left, right) => (
    left.uri === right.uri
      ? left.range.start.line - right.range.start.line || left.range.start.character - right.range.start.character
      : left.uri.localeCompare(right.uri)
  ))
  return result
}

/** 位置结果的构造函数：类型/成员都走它。 */
function addType(locations, context, type) {
  locations.push(locationOf(context, type.file, type.nameRange))
}

function addMember(locations, context, entry) {
  locations.push(locationOf(context, entry.type.file, entry.member.nameRange))
}

/** 声明范围 → LSP Range。 */
function rangeOfNode(node) {
  return {
    start: { line: node.startPosition.row, character: node.startPosition.column },
    end: { line: node.endPosition.row, character: node.endPosition.column },
  }
}

/** 光标落在名字第一个字符上时的位置。 */
function positionOfNameNode(node) {
  return { line: node.startPosition.row, character: node.startPosition.column }
}

/** import 文本 → 声明目标。 */
function resolveImportTargets(index, context, symbol) {
  const text = symbol.importNode.text
  const match = /^import\s+(static\s+)?([\w$]+(?:\.[\w$]+)*?)(\.\*)?\s*;/.exec(text)
  if (match === null) return []
  const isStatic = match[1] !== undefined
  const fqn = match[2]
  const wildcard = match[3] !== undefined
  const targets = []
  if (!isStatic || wildcard) {
    for (const type of resolveTypeCandidates(index, context, fqn)) targets.push({ kind: 'type', type })
    return targets
  }
  const dot = fqn.lastIndexOf('.')
  const owner = dot < 0 ? '' : fqn.slice(0, dot)
  const memberName = dot < 0 ? fqn : fqn.slice(dot + 1)
  for (const type of resolveTypeCandidates(index, context, owner)) {
    const methods = findMethods(index, type, memberName, undefined)
    for (const method of methods) targets.push({ kind: 'member', ...method })
    const field = findField(index, type, memberName)
    if (field !== undefined) targets.push({ kind: 'member', ...field })
    if (methods.length === 0 && field === undefined) targets.push({ kind: 'type', type })
  }
  return targets
}

/** 当前文件记录里按名字与起始位置找成员声明。 */
function memberTargetAt(context, typeFqn, name, node) {
  const type = context.typeByFqn(typeFqn)
  if (type === undefined) return undefined
  const member = (type.members ?? []).find((entry) => (
    entry.name === name
    && entry.nameRange.start.line === node.startPosition.row
    && entry.nameRange.start.character === node.startPosition.column
  ))
  return member === undefined ? undefined : { kind: 'member', type, member }
}

/**
 * 光标处符号 → 声明目标。
 *
 * target: `{ kind: 'type', type }` | `{ kind: 'member', type, member }`
 *       | `{ kind: 'local', context, node }` | `{ kind: 'node', context, node }`
 */
export function resolveTargets(index, context, symbol, position) {
  if (symbol === undefined) return []
  switch (symbol.kind) {
    case 'typeDeclaration': {
      const fqn = context.enclosingTypeFqn(symbol.node)
      const type = context.typeByFqn(fqn) ?? typeDeclOf(index, fqn)
      return type === undefined ? [{ kind: 'node', context, node: symbol.node }] : [{ kind: 'type', type }]
    }
    case 'typeReference':
    case 'annotation':
      return resolveTypeCandidates(index, context, symbol.name).map((type) => ({ kind: 'type', type }))
    case 'methodDeclaration':
    case 'constructorDeclaration':
    case 'fieldDeclaration':
    case 'enumConstantDeclaration': {
      const owner = enclosingTypeDecl(index, context, symbol.node)
      const found = owner === undefined ? undefined : memberTargetAt(context, owner.fqn, symbol.name, symbol.node)
      return found === undefined ? [{ kind: 'node', context, node: symbol.node }] : [found]
    }
    case 'localDeclaration':
    case 'parameterDeclaration':
      return [{ kind: 'local', context, node: symbol.node }]
    case 'import':
      return resolveImportTargets(index, context, symbol)
    case 'methodCall':
    case 'methodReference': {
      const call = resolveCall(index, context, symbol, position)
      const targets = call.methods.map((entry) => ({ kind: 'member', ...entry }))
      if (targets.length === 0 && call.accessor !== undefined) targets.push({ kind: 'member', ...call.accessor })
      return targets
    }
    case 'constructorCall': {
      const typeNode = symbol.callNode?.childForFieldName('type')
      const typeText = typeNode?.text ?? symbol.name
      const targets = []
      for (const type of resolveTypeCandidates(index, context, typeText)) {
        const constructors = (type.members ?? []).filter((member) => member.kind === 'constructor' && arityMatches(member, symbol.argCount ?? 0))
        if (constructors.length === 0) targets.push({ kind: 'type', type })
        else for (const constructor of constructors) targets.push({ kind: 'member', type, member: constructor })
      }
      return targets
    }
    case 'fieldAccess': {
      const receiver = receiverTypeRef(index, context, symbol.receiver, position)
      const receiverDecl = typeDeclForTypeRef(index, receiver)
      if (receiverDecl === undefined) return []
      const field = findField(index, receiverDecl, symbol.name) ?? findEnumConstant(index, receiverDecl, symbol.name)
      return field === undefined ? [] : [{ kind: 'member', ...field }]
    }
    case 'annotationAttribute': {
      const annotationName = symbol.annotationNode?.childForFieldName('name')?.text
      if (annotationName === undefined) return []
      const targets = []
      for (const type of resolveTypeCandidates(index, context, annotationName)) {
        for (const method of findMethods(index, type, symbol.name, 0)) targets.push({ kind: 'member', ...method })
      }
      return targets
    }
    case 'variable': {
      const local = localDeclarationAt(context, symbol.node, symbol.name, position)
      if (local !== undefined) return [{ kind: 'local', context, node: local.nameNode ?? local.node }]
      const enclosing = enclosingTypeDecl(index, context, symbol.node)
      if (enclosing !== undefined) {
        const field = findField(index, enclosing, symbol.name)
        if (field !== undefined) return [{ kind: 'member', ...field }]
      }
      const typeCandidates = resolveTypeCandidates(index, context, symbol.name)
      if (typeCandidates.length > 0) return typeCandidates.map((candidate) => ({ kind: 'type', type: candidate }))
      for (const owner of staticImportOwners(index, context, symbol.name)) {
        const field = findField(index, owner, symbol.name)
        if (field !== undefined) return [{ kind: 'member', ...field }]
      }
      return []
    }
    default:
      return []
  }
}

/** 目标 → 位置。 */
function targetLocation(context, target) {
  if (target.kind === 'type') return locationOf(context, target.type.file, target.type.nameRange)
  if (target.kind === 'member') return locationOf(context, target.type.file, target.member.nameRange)
  const targetContext = target.context ?? context
  return locationOf(targetContext, targetContext.relPath, rangeOfNode(target.node))
}

/** 解析定义（目标 → 位置）。 */
export function resolveDefinition(index, context, symbol, position) {
  const locations = resolveTargets(index, context, symbol, position).map((target) => targetLocation(context, target))
  return dedupeLocations(locations)
}

/** 两个目标是否是同一个声明（含 override 契约）。 */
function sameRange(left, right) {
  return left.start.line === right.start.line
    && left.start.character === right.start.character
    && left.end.line === right.end.line
    && left.end.character === right.end.character
}

function sameTarget(index, left, right) {
  if (left === undefined || right === undefined || left.kind !== right.kind) return false
  if (left.kind === 'type') return left.type.fqn === right.type.fqn
  if (left.kind === 'member') {
    if (left.type.fqn === right.type.fqn && sameRange(left.member.nameRange, right.member.nameRange)) return true
    if (left.member.kind === 'method' && right.member.kind === 'method'
      && left.member.name === right.member.name && left.member.arity === right.member.arity) {
      return isSubtype(index, left.type.fqn, right.type.fqn) || isSubtype(index, right.type.fqn, left.type.fqn)
    }
    return false
  }
  const leftContext = left.context?.relPath
  const rightContext = right.context?.relPath
  return leftContext === rightContext && sameRange(rangeOfNode(left.node), rangeOfNode(right.node))
}

/** 名称 → 候选文件集合。 */
function candidateFiles(index, names) {
  const files = new Set()
  for (const name of names) {
    for (const relativePath of index.maps.filesByName.get(name) ?? []) files.add(relativePath)
  }
  return [...files].sort()
}

/** JavaBeans 访问器候选名。 */
function accessorNames(name) {
  if (name === '') return []
  const upper = name[0].toUpperCase() + name.slice(1)
  return [`get${upper}`, `set${upper}`, `is${upper}`]
}

/** 类型引用。 */
async function collectTypeReferences(index, context, target, store, add, deadline) {
  const type = target.type
  const files = candidateFiles(index, [type.name])
  for (const relativePath of files) {
    if (Date.now() > deadline) return
    const fileContext = relativePath === context.relPath ? context : await store.get(relativePath)
    if (fileContext === undefined) continue
    for (const node of fileContext.tree.rootNode.descendantsOfType(['type_identifier', 'identifier'])) {
      if (node.text !== type.name) continue
      const position = positionOfNameNode(node)
      const symbol = symbolAt(fileContext, position)
      if (symbol === undefined || symbol.kind === 'typeDeclaration' || symbol.kind === 'import') continue
      const targets = resolveTargets(index, fileContext, symbol, position)
      if (!targets.some((candidate) => sameTarget(index, candidate, target))) continue
      if (!add(locationOf(fileContext, fileContext.relPath, rangeOfNode(node)))) return
    }
  }
}

/** 方法调用 / 方法引用。 */
async function collectMethodReferences(index, context, target, store, add, deadline) {
  const name = target.member.name
  const files = candidateFiles(index, [name])
  for (const relativePath of files) {
    if (Date.now() > deadline) return
    const fileContext = relativePath === context.relPath ? context : await store.get(relativePath)
    if (fileContext === undefined) continue
    for (const node of fileContext.tree.rootNode.descendantsOfType(['method_invocation', 'method_reference'])) {
      const nameNode = node.childForFieldName('name')
      if (nameNode === null || nameNode.text !== name) continue
      const position = positionOfNameNode(nameNode)
      const symbol = symbolAt(fileContext, position)
      if (symbol === undefined || (symbol.kind !== 'methodCall' && symbol.kind !== 'methodReference')) continue
      const targets = resolveTargets(index, fileContext, symbol, position)
      if (!targets.some((candidate) => sameTarget(index, candidate, target))) continue
      if (!add(locationOf(fileContext, fileContext.relPath, rangeOfNode(nameNode)))) return
    }
  }
}

/** 字段 / record 组件 / 枚举常量（含 Lombok 访问器调用）。 */
async function collectFieldReferences(index, context, target, store, add, deadline) {
  const field = target.member
  const names = field.kind === 'enumConstant' ? [field.name] : [field.name, ...accessorNames(field.name)]
  const files = candidateFiles(index, names)
  for (const relativePath of files) {
    if (Date.now() > deadline) return
    const fileContext = relativePath === context.relPath ? context : await store.get(relativePath)
    if (fileContext === undefined) continue
    for (const node of fileContext.tree.rootNode.descendantsOfType(['method_invocation', 'identifier'])) {
      const nameNode = node.type === 'method_invocation' ? node.childForFieldName('name') : node
      if (nameNode === null || !names.includes(nameNode.text)) continue
      const position = positionOfNameNode(nameNode)
      const symbol = symbolAt(fileContext, position)
      if (symbol === undefined || symbol.isDeclaration || symbol.kind === 'import') continue
      const targets = resolveTargets(index, fileContext, symbol, position)
      if (!targets.some((candidate) => sameTarget(index, candidate, target))) continue
      if (!add(locationOf(fileContext, fileContext.relPath, rangeOfNode(nameNode)))) return
    }
  }
}

/** 构造器：`new T(...)`。 */
async function collectConstructorReferences(index, context, target, store, add, deadline) {
  const type = target.type
  const files = candidateFiles(index, [type.name])
  for (const relativePath of files) {
    if (Date.now() > deadline) return
    const fileContext = relativePath === context.relPath ? context : await store.get(relativePath)
    if (fileContext === undefined) continue
    for (const node of fileContext.tree.rootNode.descendantsOfType('object_creation_expression')) {
      const typeNode = node.childForFieldName('type')
      if (typeNode === null) continue
      const simpleName = typeNode.text.split('.').pop()
      if (simpleName !== type.name) continue
      const position = positionOfNameNode(typeNode)
      const symbol = symbolAt(fileContext, position)
      if (symbol === undefined || symbol.kind !== 'constructorCall') continue
      const targets = resolveTargets(index, fileContext, symbol, position)
      if (!targets.some((candidate) => sameTarget(index, candidate, target))) continue
      if (!add(locationOf(fileContext, fileContext.relPath, rangeOfNode(typeNode)))) return
    }
  }
}

/** 局部变量 / 参数：只查当前文件。 */
async function collectLocalReferences(index, context, target, add, deadline) {
  const fileContext = target.context ?? context
  const name = target.node.text
  for (const node of fileContext.tree.rootNode.descendantsOfType('identifier')) {
    if (node.text !== name) continue
    const position = positionOfNameNode(node)
    const symbol = symbolAt(fileContext, position)
    if (symbol === undefined) continue
    const targets = resolveTargets(index, fileContext, symbol, position)
    if (!targets.some((candidate) => sameTarget(index, candidate, target))) continue
    if (!add(locationOf(fileContext, fileContext.relPath, rangeOfNode(node)))) return
    if (Date.now() > deadline) return
  }
}

/**
 * 引用查询。
 *
 * 恒包含声明；方法与访问器按 override/契约关系合并；接收者类型解析不出来时宁可不返回，
 * 避免把同名方法算成调用方。5s 预算内尽量查完，结果上限 1000。
 *
 * @param {object} index
 * @param {import('./context.mjs').FileContext} context
 * @param {object} symbol
 * @param {{ line: number, character: number }} position
 * @param {import('./context.mjs').ContextStore} store
 * @param {{ timeoutMs?: number, maxResults?: number }} [options]
 * @returns {Promise<{ uri: string, range: object }[]>}
 */
export async function resolveReferences(index, context, symbol, position, store, options = {}) {
  const targets = resolveTargets(index, context, symbol, position)
  if (targets.length === 0) return []
  const maxResults = options.maxResults ?? 1000
  const deadline = Date.now() + (options.timeoutMs ?? 5000)
  const locations = []
  const seen = new Set()
  const add = (location) => {
    if (locations.length >= maxResults) return false
    const key = `${location.uri}|${location.range.start.line}|${location.range.start.character}|${location.range.end.line}|${location.range.end.character}`
    if (seen.has(key)) return true
    seen.add(key)
    locations.push(location)
    return true
  }

  for (const target of targets) add(targetLocation(context, target))
  for (const target of targets) {
    if (locations.length >= maxResults) break
    if (target.kind === 'type') await collectTypeReferences(index, context, target, store, add, deadline)
    else if (target.kind === 'member' && target.member.kind === 'method') await collectMethodReferences(index, context, target, store, add, deadline)
    else if (target.kind === 'member' && target.member.kind === 'constructor') await collectConstructorReferences(index, context, target, store, add, deadline)
    else if (target.kind === 'member') await collectFieldReferences(index, context, target, store, add, deadline)
    else if (target.kind === 'local' || target.kind === 'node') await collectLocalReferences(index, context, target, add, deadline)
    if (Date.now() > deadline) break
  }
  return dedupeLocations(locations)
}

/** 在子类型闭包里找直接 override。 */
function overridingMethods(index, ownerType, member) {
  const found = []
  for (const fqn of subtypeClosure(index, ownerType.fqn)) {
    const type = typeDeclOf(index, fqn)
    if (type === undefined) continue
    if (type.kind === 'interface' || type.kind === 'annotation') continue
    const override = (type.members ?? []).find((candidate) => (
      candidate.kind === 'method'
      && candidate.name === member.name
      && arityMatches(candidate, member.arity)
    ))
    if (override !== undefined) found.push({ type, member: override })
  }
  return found
}

/** 类型的所有实现（具体子类型；没有具体子类型时退回子接口）。 */
function implementingTypes(index, typeDecl) {
  const concrete = []
  const interfaces = []
  for (const fqn of subtypeClosure(index, typeDecl.fqn)) {
    const type = typeDeclOf(index, fqn)
    if (type === undefined) continue
    if (type.kind === 'class' || type.kind === 'record' || type.kind === 'enum') concrete.push(type)
    else if (type.kind === 'interface') interfaces.push(type)
  }
  return concrete.length > 0 ? concrete : interfaces
}

/**
 * 实现查询。
 *
 * 方法：在子类型闭包里找直接声明了同名同 arity 方法的类/record/enum。
 * 类型：返回具体子类型；没有具体子类型时返回子接口。
 *
 * @returns {{ uri: string, range: object }[]}
 */
export function resolveImplementation(index, context, symbol, position) {
  if (symbol === undefined) return []
  const locations = []
  if (symbol.kind === 'typeDeclaration' || symbol.kind === 'typeReference') {
    for (const type of resolveTypeCandidates(index, context, symbol.name)) {
      for (const implementation of implementingTypes(index, type)) addType(locations, context, implementation)
    }
    return dedupeLocations(locations)
  }

  const entries = []
  if (symbol.kind === 'methodDeclaration') {
    const owner = enclosingTypeDecl(index, context, symbol.node)
    if (owner !== undefined) {
      const member = (owner.members ?? []).find((candidate) => (
        candidate.kind === 'method'
        && candidate.name === symbol.name
        && candidate.nameRange.start.line === symbol.node.startPosition.row
        && candidate.nameRange.start.character === symbol.node.startPosition.column
      ))
      if (member !== undefined) entries.push({ type: owner, member })
    }
  } else if (symbol.kind === 'methodCall' || symbol.kind === 'methodReference') {
    const call = resolveCall(index, context, symbol, position)
    entries.push(...call.methods)
  }

  for (const entry of entries) {
    for (const implementation of overridingMethods(index, entry.type, entry.member)) addMember(locations, context, implementation)
  }
  return dedupeLocations(locations)
}

/** 悬停/实现等场景需要的方法查找导出。 */
export { typeDeclOf, typeDeclForTypeRef, findEnumConstant, localDeclarationAt, inferredTypeText, typeArguments }
