import { isDeepStrictEqual } from 'node:util'

/** One setting an update changed, as an audit entry records it. */
export interface AuditChange {
  field: string
  from: unknown
  to: unknown
}

/**
 * What an update changed, for an entry's `metadata.changes`, so a reader can tell tightening a
 * policy from loosening it. Compares the fields of `after`; the caller leaves out secrets.
 */
export function auditChanges(
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>
): AuditChange[] {
  return Object.keys(after)
    .filter(
      (field) => after[field] !== undefined && !isDeepStrictEqual(before[field], after[field])
    )
    .map((field) => ({ field, from: before[field] ?? null, to: after[field] }))
}
