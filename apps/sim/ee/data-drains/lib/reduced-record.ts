import { isRecordLike } from '@sim/utils/object'

/** What a reader needs to place a record: which one it is, who acted, what they did, and when. */
const IDENTIFYING_FIELD = /^action$|Id$|At$/

/** An identifying field over this size is not a usable id, so a record may lose it like any other. */
const IDENTIFYING_FIELD_MAX_BYTES = 1024

/**
 * Whether a record keeps the field at any size limit. The few it keeps are small, so a reduced
 * record always fits and no record can stop its drain.
 */
function isAlwaysKept(name: string, bytes: number): boolean {
  if (name === 'id' || name === 'truncatedFields') return true
  return IDENTIFYING_FIELD.test(name) && bytes <= IDENTIFYING_FIELD_MAX_BYTES
}

export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8')
}

/** The fields an oversized record may lose, given each field's size, largest first. */
export function droppableFields(sizes: Record<string, number>): string[] {
  return Object.entries(sizes)
    .filter(([name, bytes]) => !isAlwaysKept(name, bytes))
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

/** A record as a destination sends it. */
interface SerializedRecord<T> {
  record: T | Record<string, unknown>
  json: string
  bytes: number
}

/**
 * Serializes `record`, without its largest fields when it is over `maxBytes`, so one oversized
 * record is delivered reduced instead of stopping its drain. `serialize` adds whatever envelope the
 * destination wraps the record in.
 */
export function serializeWithin<T>(
  record: T,
  maxBytes: number,
  serialize: (record: T | Record<string, unknown>) => string = JSON.stringify
): SerializedRecord<T> {
  const measured = (candidate: T | Record<string, unknown>): SerializedRecord<T> => {
    const json = serialize(candidate)
    return { record: candidate, json, bytes: Buffer.byteLength(json, 'utf8') }
  }
  let result = measured(record)
  if (result.bytes <= maxBytes || !isRecordLike(record)) return result
  const sizes = Object.fromEntries(
    Object.entries(record).map(([name, value]) => [name, jsonBytes(value)])
  )
  let reduced: Record<string, unknown> = record
  for (const name of droppableFields(sizes)) {
    reduced = withoutFields(reduced, [name])
    result = measured(reduced)
    if (result.bytes <= maxBytes) break
  }
  return result
}
