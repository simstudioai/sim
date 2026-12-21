import { formatDate } from '@sim/utils/formatting'

/** When a retired workspace was deleted, or will be unless it is transferred first, if ever. */
export function deletionText(workspace: {
  deletesAt: string | null
  deletedAt: string | null
}): string {
  if (workspace.deletedAt) return `Deleted ${formatDate(new Date(workspace.deletedAt))}`
  return workspace.deletesAt
    ? `Deletes ${formatDate(new Date(workspace.deletesAt))}`
    : 'Kept for its member'
}
