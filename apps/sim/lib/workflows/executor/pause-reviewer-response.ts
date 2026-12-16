import { isRecordLike, toRecord } from '@sim/utils/object'
import { PAUSE_RESUME } from '@/executor/constants'
import type { PauseInputField, PausePoint } from '@/executor/types'

/** Each scrubbed field with the literal default captured for it, if any. */
function withLiteralDefaults(
  point: Pick<PausePoint, 'inputFields' | 'inputDefaults'>
): Array<PauseInputField & { value?: unknown }> {
  const defaults = point.inputDefaults ?? {}
  return (point.inputFields ?? []).map((field) =>
    Object.hasOwn(defaults, field.name) ? { ...field, value: defaults[field.name] } : field
  )
}

/**
 * The `response` a reader of a pause point sees, rebuilt from the point's scrubbed `display`
 * and `inputFields` in the shape the resume page reads (`data.operation`, `data.inputFormat`,
 * and the display content such as `data.responseStructure`).
 *
 * The stored `response` is the block's output as it ran, with every secret reference
 * resolved, its resume links, and its API-mode status and headers; it stays stored for the
 * resume itself and is never returned. Of it only the operation is read, and only when it is
 * one of the known values. A field's default is prefilled only where it was captured as a
 * literal (see `inputDefaults`). A point stored before scrubbing existed returns only its
 * operation: everything else in it, field names included, was stored resolved.
 */
export function reviewerPauseResponse(
  point: Pick<
    PausePoint,
    'response' | 'displayScrubbed' | 'display' | 'inputFields' | 'inputDefaults'
  >
): { data: unknown } {
  const stored = toRecord(toRecord(point.response).data)
  const operation = Object.values(PAUSE_RESUME.OPERATION).find(
    (known) => known === stored.operation
  )

  if (point.displayScrubbed !== true) return { data: { operation } }

  const display: unknown = point.display ?? null
  if (display !== null && !isRecordLike(display)) return { data: display }
  return {
    data: {
      ...(display ?? {}),
      operation,
      ...(point.inputFields ? { inputFormat: withLiteralDefaults(point) } : {}),
    },
  }
}
