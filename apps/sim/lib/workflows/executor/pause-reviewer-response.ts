import { isRecordLike, toRecord } from '@sim/utils/object'
import { PAUSE_RESUME } from '@/executor/constants'
import type { PauseInputField, PausePoint } from '@/executor/types'

const REVIEWER_PAUSE_OPERATIONS: ReadonlySet<unknown> = new Set(
  Object.values(PAUSE_RESUME.OPERATION)
)

const INPUT_FIELD_TYPES: ReadonlySet<unknown> = new Set([
  'string',
  'number',
  'boolean',
  'object',
  'array',
  'files',
])

/**
 * Only the name, type, and required flag of each field a point stored before pause content
 * was scrubbed: its labels, descriptions, placeholders, options, and default values were
 * resolved from the run and may hold a secret.
 */
function unscrubbedPointInputFields(inputFormat: unknown[]): PauseInputField[] {
  return inputFormat.flatMap((field) => {
    if (!isRecordLike(field) || typeof field.name !== 'string' || !field.name.trim()) return []
    const name = field.name.trim()
    return [
      {
        name,
        label: name,
        type: INPUT_FIELD_TYPES.has(field.type) ? (field.type as string) : 'string',
        required: field.required === true,
      },
    ]
  })
}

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
 * literal (see `inputDefaults`). A point stored before scrubbing existed has no display, and its
 * fields keep only their names, types, and required flags.
 */
export function reviewerPauseResponse(
  point: Pick<
    PausePoint,
    'response' | 'displayScrubbed' | 'display' | 'inputFields' | 'inputDefaults'
  >
): { data: unknown } {
  const stored = toRecord(toRecord(point.response).data)
  const operation = REVIEWER_PAUSE_OPERATIONS.has(stored.operation)
    ? (stored.operation as string)
    : undefined

  if (point.displayScrubbed !== true) {
    return {
      data: {
        operation,
        ...(Array.isArray(stored.inputFormat)
          ? { inputFormat: unscrubbedPointInputFields(stored.inputFormat) }
          : {}),
      },
    }
  }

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
