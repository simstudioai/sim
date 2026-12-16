'use client'

import { Button } from '@sim/emcn/button'
import { useRouter } from 'next/navigation'
import { ShellGate } from '@/app/(product)/_components/shell-gate/shell-gate'
import type { WorkspaceEntryDecision } from '@/app/(product)/_lib/data/workspace-entry'

type CreationPolicy = Extract<WorkspaceEntryDecision, { kind: 'blocked' }>['policy']

/** Why a viewer with no workspace cannot create one, in the legacy entry's words. */
function blockedDescription(policy: CreationPolicy) {
  if (policy.blockedReasonCode === 'organization-subscription-inactive')
    return "Your organization's subscription is inactive, so you can't create a workspace. Ask an organization owner to reactivate it."
  if (policy.blockedReasonCode === 'permission-group-denied')
    return "You don't have a workspace, and your permission group doesn't allow creating one. Ask an organization admin for access."
  if (policy.workspaceMode === 'organization')
    return "You don't have access to any of your organization's workspaces. Ask an organization admin for access. If you recently left the organization, sign out and back in."
  return 'Your plan has reached its workspace limit and none of your workspaces are active. Upgrade to create another, or contact support to restore an archived one.'
}

/** The workspace entry for a viewer it could not send straight to a workspace. */
export function WorkspaceEntry({
  decision,
}: {
  decision: Exclude<WorkspaceEntryDecision, { kind: 'redirect' }>
}) {
  const router = useRouter()
  if (decision.kind === 'blocked')
    return (
      <ShellGate title='No workspace access yet' description={blockedDescription(decision.policy)}>
        <Button variant='primary' onClick={() => router.refresh()}>
          Check again
        </Button>
      </ShellGate>
    )
  return (
    <ShellGate
      title='Something went wrong'
      description='Sim could not load your workspaces. Try again, or sign out and back in.'
    >
      <Button variant='primary' onClick={() => router.refresh()}>
        Try again
      </Button>
    </ShellGate>
  )
}
