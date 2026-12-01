/**
 * 悬停：签名 + owner + javadoc。
 *
 * 签名第一段必须是返回类型/字段类型/声明类型，`dsh-ide-window` 的链式接收者兜底会从
 * 悬停文本里取第一个大写类型名。
 */

import {
  arityMatches,
  enclosingTypeDecl,
  findField,
  localDeclarationAt,
  receiverTypeRef,
  resolveCall,
  resolveTypeCandidates,
  typeDeclForTypeRef,
  findEnumConstant,
  inferredTypeText,
} from './resolve.mjs'

const MAX_HOVER_CHARS = 4000

/** 形参文本。 */
function parameterText(parameter) {
  const type = parameter.type === '' ? 'Object' : parameter.type
  return `${type}${parameter.varargs === true ? '...' : ''} ${parameter.name}`.trim()
}

/** 方法/构造器/字段的 Java 签名。 */
function signatureOf(member, owner) {
  const mods = (member.mods ?? []).join(' ')
  const prefix = mods === '' ? '' : `${mods} `
  if (member.kind === 'constructor') {
    return `${prefix}${owner.name}(${(member.params ?? []).map(parameterText).join(', ')})`.trim()
  }
  if (member.kind === 'method') {
    const params = (member.params ?? []).map(parameterText).join(', ')
    const throws = (member.throws ?? []).length === 0 ? '' : ` throws ${member.throws.join(', ')}`
    return `${prefix}${member.type === '' ? 'void' : member.type} ${member.name}(${params})${throws}`.trim()
  }
  if (member.kind === 'enumConstant') return `${owner.name}.${member.name}`
  return `${prefix}${member.type} ${member.name}`.trim()
}

/** 类型的签名。 */
function typeSignature(type) {
  const mods = (type.mods ?? []).join(' ')
  const prefix = mods === '' ? '' : `${mods} `
  const keyword = type.kind === 'annotation' ? '@interface' : type.kind
  return `${prefix}${keyword} ${type.fqn}`
}

/** 组装 Markdown。 */
function markdown(code, detail, javadoc) {
  const parts = [`\`\`\`java\n${code}\n\`\`\``]
  if (detail !== '') parts.push(detail)
  if (javadoc !== '') parts.push(javadoc)
  const value = parts.join('\n\n')
  return value.length > MAX_HOVER_CHARS ? `${value.slice(0, MAX_HOVER_CHARS)}…` : value
}

/** 在文件记录里按名字与起始位置找成员声明。 */
function memberAt(context, typeFqn, name, node) {
  const type = context.typeByFqn(typeFqn)
  if (type === undefined) return undefined
  const member = (type.members ?? []).find((entry) => (
    entry.name === name
    && entry.nameRange.start.line === node.startPosition.row
    && entry.nameRange.start.character === node.startPosition.column
  ))
  return member === undefined ? undefined : { type, member }
}

/** 悬停目标：`{ kind, type?, member?, local? }`。 */
function hoverTarget(index, context, symbol, position) {
  switch (symbol.kind) {
    case 'methodCall':
    case 'methodReference': {
      const call = resolveCall(index, context, symbol, position)
      if (call.methods.length > 0) return { kind: 'member', type: call.methods[0].type, member: call.methods[0].member }
      if (call.accessor !== undefined) return { kind: 'member', type: call.accessor.type, member: call.accessor.member }
      return undefined
    }
    case 'fieldAccess': {
      const receiver = receiverTypeRef(index, context, symbol.receiver)
      const receiverDecl = typeDeclForTypeRef(index, receiver)
      if (receiverDecl === undefined) return undefined
      const field = findField(index, receiverDecl, symbol.name) ?? findEnumConstant(index, receiverDecl, symbol.name)
      return field === undefined ? undefined : { kind: 'member', type: field.type, member: field.member }
    }
    case 'typeReference':
    case 'typeDeclaration':
    case 'annotation': {
      const type = resolveTypeCandidates(index, context, symbol.name)[0]
      return type === undefined ? undefined : { kind: 'type', type }
    }
    case 'constructorCall': {
      const typeText = symbol.callNode?.childForFieldName('type')?.text ?? symbol.name
      const type = resolveTypeCandidates(index, context, typeText)[0]
      return type === undefined ? undefined : { kind: 'type', type }
    }
    case 'methodDeclaration':
    case 'constructorDeclaration':
    case 'annotationTypeElementDeclaration': {
      const typeFqn = context.enclosingTypeFqn(symbol.node)
      const found = memberAt(context, typeFqn, symbol.name, symbol.node)
      return found === undefined ? undefined : { kind: 'member', type: found.type, member: found.member }
    }
    case 'fieldDeclaration':
    case 'enumConstantDeclaration': {
      const typeFqn = context.enclosingTypeFqn(symbol.node)
      const found = memberAt(context, typeFqn, symbol.name, symbol.node)
      return found === undefined ? undefined : { kind: 'member', type: found.type, member: found.member }
    }
    case 'localDeclaration':
    case 'parameterDeclaration': {
      const local = localDeclarationAt(context, symbol.node, symbol.name, position)
      if (local !== undefined) {
        const typeText = local.typeText === 'var'
          ? inferredTypeText(index, context, local.node)
          : local.typeText
        return { kind: 'local', local, typeText }
      }
      // 光标就在声明名上：按声明自身渲染，不能让“查不到更早的声明”把它变成无悬停。
      const parent = symbol.node.parent
      if (parent?.type === 'variable_declarator') {
        const holder = parent.parent
        const declared = holder?.childForFieldName('type')?.text ?? ''
        const typeText = declared === 'var' ? inferredTypeText(index, context, parent) : declared
        return { kind: 'local', local: { name: symbol.name, typeText }, typeText }
      }
      if (parent?.type === 'formal_parameter' || parent?.type === 'spread_parameter'
        || parent?.type === 'catch_formal_parameter') {
        const typeText = parent.childForFieldName('type')?.text ?? ''
        return { kind: 'local', local: { name: symbol.name, typeText }, typeText }
      }
      if (parent?.type === 'lambda_expression') {
        return { kind: 'local', local: { name: symbol.name, typeText: '' }, typeText: '' }
      }
      return undefined
    }
    case 'variable': {
      const local = localDeclarationAt(context, symbol.node, symbol.name, position)
      if (local !== undefined) {
        const typeText = local.typeText === 'var'
          ? inferredTypeText(index, context, local.node)
          : local.typeText
        return { kind: 'local', local, typeText }
      }
      const enclosing = enclosingTypeDecl(index, context, symbol.node)
      if (enclosing !== undefined) {
        const field = findField(index, enclosing, symbol.name)
        if (field !== undefined) return { kind: 'member', type: field.type, member: field.member }
      }
      const type = resolveTypeCandidates(index, context, symbol.name)[0]
      return type === undefined ? undefined : { kind: 'type', type }
    }
    case 'annotationAttribute': {
      const annotationName = symbol.annotationNode?.childForFieldName('name')?.text
      if (annotationName === undefined) return undefined
      const type = resolveTypeCandidates(index, context, annotationName)[0]
      if (type === undefined) return undefined
      const call = resolveCall(index, context, { name: symbol.name, receiver: undefined, argCount: 0, node: symbol.node }, position)
      void call
      const method = (type.members ?? []).find((member) => member.kind === 'method' && member.name === symbol.name && arityMatches(member, 0))
      return method === undefined ? undefined : { kind: 'member', type, member: method }
    }
    default:
      return undefined
  }
}

/**
 * 计算光标处的悬停内容。
 *
 * @returns {{ contents: { kind: 'markdown', value: string }, range: object }|undefined}
 */
export function hoverAt(index, context, symbol, position) {
  const target = hoverTarget(index, context, symbol, position)
  if (target === undefined) return undefined
  let value
  if (target.kind === 'type') {
    value = markdown(typeSignature(target.type), target.type.fqn, target.type.javadoc ?? '')
  } else if (target.kind === 'member') {
    const owner = target.type
    const member = target.member
    value = markdown(
      signatureOf(member, owner),
      member.kind === 'enumConstant' ? owner.fqn : `${owner.fqn}#${member.name}`,
      member.javadoc ?? '',
    )
  } else {
    value = markdown(`${target.typeText === '' ? 'Object' : target.typeText} ${target.local.name}`, '', '')
  }
  return {
    contents: { kind: 'markdown', value },
    range: {
      start: { line: symbol.node.startPosition.row, character: symbol.node.startPosition.column },
      end: { line: symbol.node.endPosition.row, character: symbol.node.endPosition.column },
    },
  }
}
