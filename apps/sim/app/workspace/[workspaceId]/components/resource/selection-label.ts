import { formatCount } from '@sim/utils/formatting'
import { countLabel } from '@/lib/core/utils/count-label'

/**
 * The one delete-dialog title: `Delete {name}` for one item, `Delete N {nouns}` for several. The
 * name lives only in the title; the dialog's body states the consequence.
 */
export function deleteTitle(count: number, name: string, nouns: string): string {
  return count === 1 ? `Delete ${name}` : `Delete ${formatCount(count)} ${nouns}`
}

/**
 * Names a multi-row selection for a confirmation prompt: one row reads as itself, several read
 * as a count. Shared so the wording stays identical across every resource list — the phrasing
 * appears in destructive confirms, where an inconsistency reads as a different action.
 */
export function selectionLabel(count: number, firstName: string | undefined): string {
  if (count === 1) return firstName ?? 'selected item'
  return `${formatCount(count)} selected items`
}

export function selectionActionLabel(
  action: string,
  selectedCount: number,
  singleItemLabel = action
): string {
  if (selectedCount <= 1) return singleItemLabel
  return countedSelectionActionLabel(action, selectedCount)
}

function countedSelectionActionLabel(action: string, count: number): string {
  return `${action} ${countLabel(count, 'item')}`
}

interface SelectionToggleOptions {
  selectedCount: number
  enabledCount: number
  disabledCount: number
  isSelectedItemEnabled: boolean
  hasExactAffectedCount?: boolean
}

/**
 * Whether the selection's toggle enables or disables, and its label: one item flips, a mixed
 * selection enables the disabled ones (`Enable 2 items`).
 */
export function selectionToggle({
  selectedCount,
  enabledCount,
  disabledCount,
  isSelectedItemEnabled,
  hasExactAffectedCount = true,
}: SelectionToggleOptions): { enable: boolean; label: string } {
  const enable = selectedCount <= 1 ? !isSelectedItemEnabled : disabledCount > 0
  const action = enable ? 'Enable' : 'Disable'
  if (selectedCount <= 1) return { enable, label: action }
  if (!hasExactAffectedCount) return { enable, label: `${action} selected items` }
  return {
    enable,
    label: countedSelectionActionLabel(action, enable ? disabledCount : enabledCount),
  }
}
