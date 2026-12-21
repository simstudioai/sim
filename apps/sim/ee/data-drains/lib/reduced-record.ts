import { isRecordLike } from '@sim/utils/object'

/** Fields up to this size are always kept, so an id, an actor, or a timestamp is never dropped. */
const ALWAYS_KEPT_FIELD_BYTES = 1024

export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8')
}

/** The fields an oversized record may lose, given each field's size, largest first. */
export function droppableFields(sizes: Record<string, number>): string[] {
  return Object.entries(sizes)
    .filter(([name, bytes]) => name !== 'truncatedFields' && bytes > ALWAYS_KEPT_FIELD_BYTES)
    .sort(([, left], [, right]) => right - left)
    .map(([name]) => name)
}

/** `record` without `fields`, which it names in `truncatedFields` so a reader can tell it is partial. */
export function withoutFields(
  record: Record<string, unknown>,
  fields: readonly string[]
): Record<string, unknown> {
  const dropped = fields.filter((name) => Object.hasOwn(record, name))
  if (dropped.length === 0) return record
  const kept = { ...record }
  for (const name of dropped) delete kept[name]
  const earlier = Array.isArray(record.truncatedFields) ? record.truncatedFields : []
  return { ...kept, truncatedFields: [...earlier, ...dropped] }
}

/**
 * `record` without its largest fields when it is over `maxBytes`, so one oversized record is
 * delivered reduced instead of stopping its drain. `sizeOf` measures the record as the destination
 * sends it, envelope included.
 */
export function fitRecord<T>(
  record: T,
  maxBytes: number,
  sizeOf: (record: T | Record<string, unknown>) => number = jsonBytes
): T | Record<string, unknown> {
  if (!isRecordLike(record) || sizeOf(record) <= maxBytes) return record
  const sizes = Object.fromEntries(
    Object.entries(record).map(([name, value]) => [name, jsonBytes(value)])
  )
  let reduced: Record<string, unknown> = record
  for (const name of droppableFields(sizes)) {
    reduced = withoutFields(reduced, [name])
    if (sizeOf(reduced) <= maxBytes) break
  }
  return reduced
}
