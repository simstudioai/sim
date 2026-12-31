import { formatQuotedNameList } from '@sim/utils/string'

const MAX_LISTED_WORKSPACE_NAMES = 3

interface AcceptedInvitation {
  kind: 'organization' | 'workspace'
  organizationName: string | null
  grants: ReadonlyArray<{ workspaceId: string; workspaceName: string | null }>
}

interface AcceptanceOutcome {
  acceptedWorkspaceIds: readonly string[]
  pendingApprovalWorkspaceIds?: readonly string[]
  withheldWorkspaceIds?: readonly string[]
}

/**
 * What accepting an invitation did, for the screens that confirm it: what the invitee joined, then
 * the workspaces still waiting for an organization admin's approval and those they were not added
 * to, named from the invitation's grants.
 */
export function describeInvitationAcceptance(
  invitation: AcceptedInvitation,
  outcome: AcceptanceOutcome
): string {
  const names = (workspaceIds: readonly string[] | undefined) => {
    const listed = (workspaceIds ?? []).map(
      (workspaceId) =>
        invitation.grants.find((grant) => grant.workspaceId === workspaceId)?.workspaceName ??
        'a workspace'
    )
    return listed.length > 0 ? formatQuotedNameList(listed, MAX_LISTED_WORKSPACE_NAMES) : null
  }
  const joined =
    invitation.kind === 'organization'
      ? (invitation.organizationName ?? 'the organization')
      : names(outcome.acceptedWorkspaceIds)
  const pending = names(outcome.pendingApprovalWorkspaceIds)
  const withheld = names(outcome.withheldWorkspaceIds)
  return [
    joined ? `You joined ${joined}.` : 'Invitation accepted.',
    pending && `An organization admin needs to approve your access to ${pending}.`,
    withheld && `You weren't added to ${withheld}. Ask an organization admin to add you.`,
  ]
    .filter((sentence): sentence is string => Boolean(sentence))
    .join(' ')
}
