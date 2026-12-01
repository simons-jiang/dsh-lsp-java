/**
 * 类型名解析与类型层级。
 *
 * 解析顺序：同文件 → 单类型 import → 同包 → 通配 import → 全局唯一 → java.lang/外部 FQN。
 * 只做语法层解析，不加载 classpath；外部类型在 M4 交给 Maven sources jar。
 */

const PRIMITIVES = new Set([
  'byte', 'short', 'int', 'long', 'char', 'float', 'double', 'boolean', 'void',
])

/** 去掉类型上的注解。 */
export function stripAnnotations(text) {
  return String(text ?? '').replace(/@[\w$.]+(?:\([^)]*\))?/g, ' ').trim()
}

/** 类型文本 → 不含泛型/数组/注解的基类型。 */
export function baseTypeText(text) {
  let value = stripAnnotations(text)
  const angle = value.indexOf('<')
  if (angle >= 0) value = value.slice(0, angle)
  value = value.replace(/\[\s*\]/g, '')
  value = value.replace(/^\?\s*(?:extends|super)\s+/, '')
  return value.trim()
}

/** 类型的简单名（`Outer.Inner` → `Inner`）。 */
export function simpleTypeName(text) {
  const base = baseTypeText(text)
  const segments = base.split('.')
  return segments[segments.length - 1] ?? ''
}

/** 顶层泛型实参；没有泛型时返回空数组。 */
export function typeArguments(text) {
  const value = String(text ?? '')
  const start = value.indexOf('<')
  if (start < 0) return []
  let depth = 0
  let current = ''
  const result = []
  for (let index = start; index < value.length; index += 1) {
    const character = value[index]
    if (character === '<') {
      depth += 1
      if (depth === 1) continue
    } else if (character === '>') {
      depth -= 1
      if (depth === 0) {
        if (current.trim() !== '') result.push(current.trim())
        break
      }
    } else if (character === ',' && depth === 1) {
      result.push(current.trim())
      current = ''
      continue
    }
    if (depth >= 1) current += character
  }
  return result
}

/** 是否基础类型。 */
export function isPrimitive(name) {
  return PRIMITIVES.has(baseTypeText(name))
}

/** 文件记录 → 仅类型解析所需的轻量上下文。 */
export function lightContext(record) {
  return {
    package: record?.package ?? '',
    imports: record?.imports ?? [],
    record,
  }
}

/** 把一个候选加入结果，按 FQN 去重。 */
function pushCandidate(candidates, type) {
  if (candidates.some((candidate) => candidate.fqn === type.fqn)) return
  candidates.push(type)
}

/**
 * 解析类型名。
 *
 * @param {object} index - `{ maps }` 索引。
 * @param {object} context - FileContext 或 lightContext。
 * @param {string} text - 类型文本，如 `List<Order>`。
 * @returns {{ raw: string, candidates: object[], externalFqn?: string, typeParam?: string, primitive?: string }}
 */
export function resolveTypeName(index, context, text) {
  const raw = baseTypeText(text)
  const empty = { raw, candidates: [] }
  if (raw === '') return empty
  if (PRIMITIVES.has(raw)) return { raw, candidates: [], primitive: raw }

  const record = context.record
  const types = record?.types ?? []
  // 类型参数（泛型 T）不是可解析的类型。
  const typeParam = types.some((type) => (type.typeParams ?? []).includes(raw))
  if (typeParam) return { raw, candidates: [], typeParam: raw }

  const candidates = []
  const add = (fqn) => {
    for (const type of index.maps.typesByFqn.get(fqn) ?? []) pushCandidate(candidates, type)
  }

  if (raw.includes('.')) {
    add(raw)
    if (context.package !== '') add(`${context.package}.${raw}`)
    const dot = raw.indexOf('.')
    const head = raw.slice(0, dot)
    const tail = raw.slice(dot + 1)
    // `Outer.Inner`：先解析 Outer，再拼 Inner。
    const headCandidates = []
    for (const type of types) if (type.name === head) headCandidates.push(type)
    for (const importEntry of context.imports ?? []) {
      if (!importEntry.wildcard && !importEntry.isStatic && importEntry.simple === head) {
        for (const type of index.maps.typesByFqn.get(importEntry.fqn) ?? []) headCandidates.push(type)
      }
    }
    for (const type of index.maps.typesByName.get(head) ?? []) {
      for (const candidate of index.maps.typesByFqn.get(type) ?? []) headCandidates.push(candidate)
    }
    for (const headType of headCandidates) add(`${headType.fqn}.${tail}`)
    for (const importEntry of context.imports ?? []) {
      if (importEntry.wildcard && !importEntry.isStatic) add(`${importEntry.fqn}.${raw}`)
    }
  } else {
    for (const type of types) {
      if (type.name === raw) pushCandidate(candidates, type)
    }
    for (const importEntry of context.imports ?? []) {
      if (importEntry.wildcard || importEntry.isStatic) continue
      if (importEntry.simple === raw) add(importEntry.fqn)
    }
    if (candidates.length === 0 && context.package !== '') add(`${context.package}.${raw}`)
    if (candidates.length === 0) {
      for (const importEntry of context.imports ?? []) {
        if (importEntry.wildcard && !importEntry.isStatic) add(`${importEntry.fqn}.${raw}`)
      }
    }
    if (candidates.length === 0) {
      for (const fqn of index.maps.typesByName.get(raw) ?? []) add(fqn)
    }
  }

  if (candidates.length > 0) return { raw, candidates }

  let externalFqn
  if (raw.includes('.')) {
    externalFqn = raw
  } else {
    const single = (context.imports ?? []).find((entry) => !entry.wildcard && !entry.isStatic && entry.simple === raw)
    if (single !== undefined) {
      externalFqn = single.fqn
    } else {
      const wildcard = (context.imports ?? []).find((entry) => entry.wildcard && !entry.isStatic)
      if (wildcard !== undefined) externalFqn = `${wildcard.fqn}.${raw}`
      else if (/^[A-Z_]/.test(raw)) externalFqn = `java.lang.${raw}`
    }
  }
  return { raw, candidates, externalFqn }
}

/** 取第一个候选类型声明。 */
export function resolveFirst(index, context, text) {
  return resolveTypeName(index, context, text).candidates[0]
}

/** 类型声明的父类型列表；外部父类型以 `{ fqn, external: true }` 返回。 */
export function supertypesOf(index, typeDecl) {
  if (index.supertypeCache === undefined) index.supertypeCache = new Map()
  const cached = index.supertypeCache.get(typeDecl.fqn)
  if (cached !== undefined) return cached
  const record = typeDecl.record ?? index.maps.fileByPath.get(typeDecl.file)
  const context = lightContext(record)
  const result = []
  const seen = new Set()
  for (const entry of typeDecl.superTypes ?? []) {
    const resolved = resolveTypeName(index, context, entry.text)
    for (const type of resolved.candidates) {
      if (seen.has(type.fqn)) continue
      seen.add(type.fqn)
      result.push(type)
    }
    if (resolved.candidates.length === 0 && resolved.externalFqn !== undefined && !seen.has(resolved.externalFqn)) {
      seen.add(resolved.externalFqn)
      result.push({ fqn: resolved.externalFqn, external: true })
    }
  }
  index.supertypeCache.set(typeDecl.fqn, result)
  return result
}

/** 直接子类型：父 FQN → 子 FQN 集合。 */
export function directSubtypes(index) {
  if (index.subtypeCache !== undefined) return index.subtypeCache
  const map = new Map()
  for (const type of index.maps.allTypes) {
    for (const parent of supertypesOf(index, type)) {
      let children = map.get(parent.fqn)
      if (children === undefined) {
        children = new Set()
        map.set(parent.fqn, children)
      }
      children.add(type.fqn)
    }
  }
  index.subtypeCache = map
  return map
}

/** 一个类型的所有后代 FQN。 */
export function subtypeClosure(index, fqn) {
  const map = directSubtypes(index)
  const result = new Set()
  const queue = [...(map.get(fqn) ?? [])]
  while (queue.length > 0) {
    const current = queue.shift()
    if (result.has(current)) continue
    result.add(current)
    for (const child of map.get(current) ?? []) queue.push(child)
  }
  return result
}

/** candidate 是否是 base 的子类型（含相等）。 */
export function isSubtype(index, candidate, base) {
  if (candidate === base) return true
  const seen = new Set([candidate])
  const queue = [candidate]
  while (queue.length > 0) {
    const current = queue.shift()
    const type = (index.maps.typesByFqn.get(current) ?? [])[0]
    if (type === undefined) continue
    for (const parent of supertypesOf(index, type)) {
      if (parent.fqn === base) return true
      if (seen.has(parent.fqn)) continue
      seen.add(parent.fqn)
      queue.push(parent.fqn)
    }
  }
  return false
}
