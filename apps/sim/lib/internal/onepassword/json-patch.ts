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
 * Whether every operation is one 1Password accepts and its path names a field of the item's own
 * data, within the size bounds. Patches are applied to a plain object in this process, so a path
 * through `__proto__` would write onto every object here, and a path naming nothing would report
 * success for a patch that changed nothing.
 */
export function isSafeOnePasswordPatch(operations: unknown): operations is JsonPatchOperation[] {
  return (
    Array.isArray(operations) &&
    operations.length > 0 &&
    operations.length <= MAX_PATCH_OPERATIONS &&
    operations.every((operation) => {
      const record = recordValue(operation)
      const path = record?.path
      if (!PATCH_OPS.has(record?.op) || typeof path !== 'string') return false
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

/** Applies the Connect API's ID-aware RFC6902 path semantics. */
export function applyOnePasswordPatch(
  item: Record<string, unknown>,
  operation: JsonPatchOperation
): void {
  const segments = operation.path.split('/').filter(Boolean)
  const rootKey = segments[0]
  if (!rootKey || !segments.every((segment) => isSafeKey(segment))) return

  if (segments.length === 1) {
    if (operation.op === 'replace' || operation.op === 'add') {
      item[rootKey] = operation.value
    } else {
      delete item[rootKey]
    }
    return
  }

  let target: unknown = item
  for (let index = 0; index < segments.length - 1; index++) {
    const segment = segments[index]
    if (!segment) return
    if (Array.isArray(target)) {
      target = arrayElementForSegment(target, segment)
    } else {
      target = ownValue(recordValue(target), segment)
    }
    if (target === undefined || target === null) return
  }

  const lastSegment = segments.at(-1)
  if (!lastSegment) return

  if (operation.op === 'replace' || operation.op === 'add') {
    if (Array.isArray(target) && lastSegment === '-') {
      target.push(operation.value)
    } else if (Array.isArray(target)) {
      const index = arrayIndexForSegment(target, lastSegment)
      if (index !== -1) target[index] = operation.value
    } else {
      const record = recordValue(target)
      if (record) record[lastSegment] = operation.value
    }
    return
  }

  if (Array.isArray(target)) {
    const index = arrayIndexForSegment(target, lastSegment)
    if (index !== -1) target.splice(index, 1)
  } else {
    const record = recordValue(target)
    if (record) delete record[lastSegment]
  }
}
