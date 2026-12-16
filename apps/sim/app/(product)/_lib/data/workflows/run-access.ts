/**
 * Whether the viewer may run, stop or run from a block in the editor. The execute route runs the
 * draft, an override or a run from a block only with `write`, and cancelling a run needs `write`
 * too; neither reads workflow or block locks, so a lock never disables a run.
 */
export function canRunInEditor(permissions: { canEdit: boolean }): boolean {
  return permissions.canEdit
}

/** Why a run control is disabled for a viewer without `write`. */
export function runDeniedReason(permissions: { isOfflineMode?: boolean }): string {
  return permissions.isOfflineMode ? 'Connection lost. Refresh the page.' : 'Read-only mode'
}
