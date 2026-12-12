import { isRecordLike } from '@sim/utils/object'
import { REDACTED_MARKER, TRUNCATED_MARKER } from '@/lib/core/security/redaction'
import {
  BINARY_CONTENT_REDACTED_MARKER,
  REDACTION_FAILED_MARKER,
} from '@/lib/logs/execution/pii-redaction'

/**
 * Values the log writes in place of what it cut or hid. `[Max Depth Exceeded]` is the
 * display filter's stand-in for nesting past its limit.
 */
const REPLACEMENT_MARKERS = new Set<string>([
  REDACTED_MARKER,
  TRUNCATED_MARKER,
  REDACTION_FAILED_MARKER,
  BINARY_CONTENT_REDACTED_MARKER,
  '[Max Depth Exceeded]',
])

/** The suffix the display filter appends to a string it cut. */
const CUT_STRING_SUFFIX = /\.\.\. \[truncated \d+ chars\]$/

/** Past the display filter's depth limit, which replaces anything deeper with a marker. */
const MAX_INSPECTED_DEPTH = 60

/**
 * Whether a saved input shows a sign of having been cut or replaced on its way to the log.
 * For a log written before `savedRunChanges` was recorded, this is the only evidence:
 * every rewrite the log applies to JSON input leaves one of these marks, and a file object
 * is kept without its storage key. A literal marker in genuine input reads as a change,
 * which only ever withholds a retry.
 */
export function savedInputShowsChanges(value: unknown, depth = 0): boolean {
  if (depth > MAX_INSPECTED_DEPTH) return true
  if (typeof value === 'string') {
    return REPLACEMENT_MARKERS.has(value) || CUT_STRING_SUFFIX.test(value)
  }
  if (Array.isArray(value)) return value.some((item) => savedInputShowsChanges(item, depth + 1))
  if (!isRecordLike(value)) return false
  const isFile =
    typeof value.id === 'string' && typeof value.name === 'string' && typeof value.url === 'string'
  return isFile || Object.values(value).some((item) => savedInputShowsChanges(item, depth + 1))
}
