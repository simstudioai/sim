import { cn, focusRingOutsetClass } from '@sim/emcn'
import { toArray } from '@sim/utils/object'

/** A sub-block label's bare 14px icon button (a mode switch, an external link). */
export const SUB_BLOCK_ICON_BUTTON_CLASS = cn(
  'flex size-3.5 shrink-0 items-center justify-center rounded-sm bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-40',
  focusRingOutsetClass
)

/** The editor's collapsible section bar (Connections), shared by the live and preview editors. */
export const EDITOR_SECTION_HEADER_CLASS =
  'flex shrink-0 cursor-pointer items-center gap-2 px-2.5 py-1.25'

/**
 * Extracts the raw value from a preview context entry.
 *
 * @remarks
 * In the sub-block preview context, values are wrapped as `{ value: T }` objects
 * (the full sub-block state). In the tool-input preview context, values are already
 * raw. This function normalizes both cases to return the underlying value.
 *
 * @param raw - The preview context entry, which may be a raw value or a `{ value: T }` wrapper
 * @returns The unwrapped value, or `null` if the input is nullish
 */
export function resolvePreviewContextValue(raw: unknown): unknown {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw) {
    return (raw as Record<string, unknown>).value ?? null
  }
  return raw
}

/**
 * Parses a sub-block value that may be stored as a JSON string or as an already-parsed array.
 *
 * @remarks
 * These sub-blocks contract on a JSON string, which is what their components write. Copilot's
 * `edit_workflow` persisted them as raw arrays until it was fixed to re-serialize, so rows
 * written by older builds still hold an array. Both shapes are accepted on read.
 *
 * The element type is asserted, not validated -- callers are responsible for defaulting any
 * fields a malformed entry may be missing.
 *
 * @param value - The stored sub-block value, of unknown shape
 * @returns The parsed array, or `[]` when the value is absent, unparseable, or not an array
 */
export function parseJsonArrayValue<T>(value: unknown): T[] {
  if (!value) return []
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      return []
    }
  }
  return toArray<T>(parsed)
}
