import { isRecordLike } from '@sim/utils/object'
import { REDACTED_MARKER, TRUNCATED_MARKER } from '@/lib/core/security/redaction'
import { isLargeArrayManifest } from '@/lib/execution/payloads/large-array-manifest-metadata'
import { isLargeValueRef } from '@/lib/execution/payloads/large-value-ref'
import {
  BINARY_CONTENT_REDACTED_MARKER,
  REDACTION_FAILED_MARKER,
} from '@/lib/logs/execution/pii-redaction'

/**
 * Marks the log writer leaves on values it changed, read from logs written before
 * `savedRunChanges` recorded what changed. They are the only evidence such a log holds,
 * and a literal mark in genuine data reads as a change, which only ever withholds a retry.
 */

/** Values logs-stage masking writes when it cannot mask a value safely. */
const MASKING_MARKERS = new Set<string>([REDACTION_FAILED_MARKER, BINARY_CONTENT_REDACTED_MARKER])

/** The placeholder logs-stage masking writes in place of personal data, as `<EMAIL_ADDRESS>`. */
const MASKED_VALUE = /<[A-Z][A-Z0-9_]+>/

/**
 * Values the display filter writes in place of what it cut or hid in an input.
 * `[Max Depth Exceeded]` is its stand-in for nesting past its limit.
 */
const INPUT_REPLACEMENT_MARKERS = new Set<string>([
  REDACTED_MARKER,
  TRUNCATED_MARKER,
  '[Max Depth Exceeded]',
])

/** The suffix the display filter appends to a string it cut. */
const CUT_STRING_SUFFIX = /\.\.\. \[truncated \d+ chars\]$/

/** Past the display filter's depth limit, which replaces anything deeper with a marker. */
const MAX_INSPECTED_DEPTH = 60

function showsMark(
  value: unknown,
  isMarked: (text: string) => boolean,
  isMarkedRecord: (record: Record<string, unknown>) => boolean,
  depth: number
): boolean {
  if (depth > MAX_INSPECTED_DEPTH) return true
  if (typeof value === 'string') return isMarked(value)
  if (Array.isArray(value)) {
    return value.some((item) => showsMark(item, isMarked, isMarkedRecord, depth + 1))
  }
  if (!isRecordLike(value)) return false
  return (
    isMarkedRecord(value) ||
    Object.values(value).some((item) => showsMark(item, isMarked, isMarkedRecord, depth + 1))
  )
}

function isMasked(text: string): boolean {
  return MASKING_MARKERS.has(text) || MASKED_VALUE.test(text)
}

/**
 * A value stored outside the log, of which the log holds only a reference and a short
 * preview. Masking re-stores such a value whole, so marks past its preview are out of
 * sight: it counts as changed.
 */
function isStoredElsewhere(record: Record<string, unknown>): boolean {
  return isLargeValueRef(record) || isLargeArrayManifest(record)
}

/**
 * Whether a saved input was cut, redacted or masked on its way to the log. Every rewrite
 * the log applies to JSON input leaves one of these marks, and a file object is kept
 * without its storage key.
 */
export function savedInputShowsChanges(value: unknown): boolean {
  return showsMark(
    value,
    (text) => isMasked(text) || INPUT_REPLACEMENT_MARKERS.has(text) || CUT_STRING_SUFFIX.test(text),
    (record) =>
      isStoredElsewhere(record) ||
      (typeof record.id === 'string' &&
        typeof record.name === 'string' &&
        typeof record.url === 'string'),
    0
  )
}

/**
 * Whether a saved block output may have been masked on its way to the log. Block outputs
 * are saved uncut, so only masking marks them, and a file object in an output is kept
 * whole; a value stored outside the log cannot be read here, so it counts as masked.
 */
export function savedOutputShowsMasking(value: unknown): boolean {
  return showsMark(value, isMasked, isStoredElsewhere, 0)
}
