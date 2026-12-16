/**
 * What an accepted invitation did not grant yet, for the screens that confirm the acceptance, or
 * null when it granted everything.
 */
export function describeHeldWorkspaceAccess(accepted: {
  pendingApprovalWorkspaceIds?: readonly string[]
  withheldWorkspaceIds?: readonly string[]
}): string | null {
  const pending = accepted.pendingApprovalWorkspaceIds?.length ?? 0
  const withheld = accepted.withheldWorkspaceIds?.length ?? 0
  const notes = [
    pending > 0 &&
      `An organization admin needs to approve your access to ${workspaceCount(pending)}.`,
    withheld > 0 &&
      `You weren't added to ${workspaceCount(withheld)}. Ask an organization admin to add you.`,
  ].filter((note): note is string => typeof note === 'string')
  return notes.length > 0 ? notes.join(' ') : null
}

function workspaceCount(count: number): string {
  return count === 1 ? '1 workspace' : `${count} workspaces`
}
