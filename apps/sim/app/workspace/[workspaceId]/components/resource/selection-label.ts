import { formatCount } from '@sim/utils/formatting'
import { countLabel } from '@/lib/core/utils/count-label'

/**
 * The one delete-dialog title: `Delete {name}` for one item, `Delete N {nouns}` for several. The
 * name lives only in the title; the dialog's body states the consequence.
 */
export function deleteTitle(count: number, name: string, nouns: string): string {
  return count === 1 ? `Delete ${name}` : `Delete ${formatCount(count)} ${nouns}`
}

interface DeleteFolderedTitleOptions {
  itemCount: number
  folderCount: number
  /** The one selected row's name, when known. */
  firstName: string | undefined
  /** The list's resource kind, such as `{ one: 'table', many: 'tables' }`. */
  noun: { one: string; many: string }
}

/**
 * {@link deleteTitle} for a list of one resource kind and its folders. Several rows count as the
 * kind, `folders`, or `items` when both are picked; one row without a known name reads as its
 * kind (`Delete table`, `Delete folder`).
 */
export function deleteFolderedTitle({
  itemCount,
  folderCount,
  firstName,
  noun,
}: DeleteFolderedTitleOptions): string {
  const nouns = folderCount === 0 ? noun.many : itemCount === 0 ? 'folders' : 'items'
  const name = firstName ?? (itemCount > 0 ? noun.one : 'folder')
  return deleteTitle(itemCount + folderCount, name, nouns)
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
