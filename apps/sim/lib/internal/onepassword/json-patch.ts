import { isSafeKey } from '@/tools/safe-assign'

export interface JsonPatchOperation {
  op: 'add' | 'remove' | 'replace'
  path: string
  value?: unknown
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** The most operations one item patch may carry. */
export const MAX_PATCH_OPERATIONS = 500

/** The most segments one patch path may have; 1Password item paths are a few levels deep. */
export const MAX_PATCH_PATH_DEPTH = 16

/** The operations 1Password's item patch accepts; anything else would be applied as a removal. */
const PATCH_OPS = new Set<unknown>(['add', 'remove', 'replace'])

/**
 * Whether every operation is one 1Password accepts and its path is a non-empty path of safe keys,
 * within the size bounds. Patches are applied to a plain object in this process, so a path through
 * `__proto__` would write onto every object here. Whether a path reaches a field of the item is
 * known only once applied ({@link applyOnePasswordPatch}).
 */
export function isSafeOnePasswordPatch(operations: unknown): operations is JsonPatchOperation[] {
  return (
    Array.isArray(operations) &&
    operations.length > 0 &&
    operations.length <= MAX_PATCH_OPERATIONS &&
    operations.every((operation) => {
      const record = recordValue(operation)
      const path = record?.path
      if (!record || !PATCH_OPS.has(record.op) || typeof path !== 'string') return false
      // RFC 6902: add and replace carry a value; without one the target would be blanked.
      if (record.op !== 'remove' && !Object.hasOwn(record, 'value')) return false
      const segments = path.split('/').filter(Boolean)
      return (
        segments.length > 0 &&
        segments.length <= MAX_PATCH_PATH_DEPTH &&
        path.split('/').every((segment) => isSafeKey(segment))
      )
    })
  )
}

/** A record's own property, never one inherited from its prototype. */
function ownValue(record: Record<string, unknown> | undefined, key: string): unknown {
  return record && Object.hasOwn(record, key) ? record[key] : undefined
}

function arrayIndexForSegment(target: unknown[], segment: string): number {
  const byId = target.findIndex((element) => recordValue(element)?.id === segment)
  if (byId !== -1) return byId
  const index = Number(segment)
  return Number.isInteger(index) && index >= 0 && index < target.length ? index : -1
}

function arrayElementForSegment(target: unknown[], segment: string): unknown {
  const index = arrayIndexForSegment(target, segment)
  return index === -1 ? undefined : target[index]
}

/**
 * Applies one operation with the Connect API's ID-aware RFC 6902 path semantics, and returns
 * whether it reached its target. As in RFC 6902, `replace` and `remove` need an existing target,
 * `add` an existing parent, and `add` into an array inserts. As in the Connect API, a single element
 * added at an array appends to it. A patch naming nothing is refused, never reported as a change.
 */
export function applyOnePasswordPatch(
  item: Record<string, unknown>,
  operation: JsonPatchOperation
): boolean {
  const segments = operation.path.split('/').filter(Boolean)
  const lastSegment = segments.at(-1)
  if (!lastSegment || !segments.every((segment) => isSafeKey(segment))) return false

  let target: unknown = item
  for (const segment of segments.slice(0, -1)) {
    target = Array.isArray(target)
      ? arrayElementForSegment(target, segment)
      : ownValue(recordValue(target), segment)
    if (target === undefined) return false
  }

  if (Array.isArray(target)) {
    if (operation.op === 'add') {
      const found = lastSegment === '-' ? -1 : arrayIndexForSegment(target, lastSegment)
      const index =
        found === -1 && (lastSegment === '-' || lastSegment === String(target.length))
          ? target.length
          : found
      if (index === -1) return false
      target.splice(index, 0, operation.value)
      return true
    }
    const index = arrayIndexForSegment(target, lastSegment)
    if (index === -1) return false
    if (operation.op === 'remove') target.splice(index, 1)
    else target[index] = operation.value
    return true
  }

  const record = recordValue(target)
  if (!record) return false
  const existing = ownValue(record, lastSegment)
  // Connect appends a single element added to an array, e.g. a field added at `/fields`.
  if (operation.op === 'add' && Array.isArray(existing) && !Array.isArray(operation.value)) {
    existing.push(operation.value)
    return true
  }
  if (operation.op !== 'add' && !Object.hasOwn(record, lastSegment)) return false
  if (operation.op === 'remove') delete record[lastSegment]
  else record[lastSegment] = operation.value
  return true
}
