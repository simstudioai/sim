import type { ReactNode } from 'react'
import { formatCount } from '@sim/utils/formatting'

/**
 * The collapsed text of a multi-select picker's trigger, one shape for every picker: the picked
 * option's label when there is one, `N selected` for two or more. Nothing picked is the
 * caller's own text (a placeholder or an "All" label), so pass a count of at least one.
 * A label still loading reads `1 selected`, never the raw value.
 *
 * Canvas block value previews (`summarizeNames` in `lib/workflows/subblocks/display.ts`) and the
 * editor's dropdown badges list the picked names on purpose: they show a value, not a picker.
 */
export function selectionSummary<Label extends ReactNode = string>(
  count: number,
  firstLabel: Label | undefined
): Label | string {
  if (count === 1) return firstLabel ?? '1 selected'
  return `${formatCount(count)} selected`
}
