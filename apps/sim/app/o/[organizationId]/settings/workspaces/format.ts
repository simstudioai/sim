import { formatDate } from '@sim/utils/formatting'

/** A count with its noun, pluralized with an `s`. */
export function plural(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`
}

/** When a retired workspace was deleted, or will be unless it is transferred first. */
export function deletionText(workspace: { deletesAt: string; deletedAt: string | null }): string {
  return workspace.deletedAt
    ? `Deleted ${formatDate(new Date(workspace.deletedAt))}`
    : `Deletes ${formatDate(new Date(workspace.deletesAt))}`
}
