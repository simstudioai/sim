'use client'

import { RequestAccessAction } from '@/components/access-requests/request-access-action'
import type { AccessRequestScope } from '@/lib/api/contracts/access-requests'
import { useDiscoverAccessRequests } from '@/hooks/queries/access-requests'

type CreditLimitTargetKind = 'usage_limit' | 'workspace_usage_limit'

/** The request that raises a usage refusal's limit: a member cap, or a workspace budget. */
export function creditLimitTargetKind(scope: unknown): CreditLimitTargetKind | null {
  return scope === 'member' ? 'usage_limit' : scope === 'workspace' ? 'workspace_usage_limit' : null
}

interface CreditLimitRequestActionProps {
  scope: AccessRequestScope
  /** A member's own credit cap, or the workspace's credit budget. */
  targetKind: CreditLimitTargetKind
  /** `end` when the action ends a section header (see `RequestAccessAction`). */
  edge?: 'end'
}

/**
 * Offers a request for a higher credit limit once the server confirms the viewer can request one:
 * a member under a cap, or a workspace admin under a budget. A transient rate limit never becomes
 * a request.
 */
export function CreditLimitRequestAction({
  scope,
  targetKind,
  edge,
}: CreditLimitRequestActionProps) {
  const discovery = useDiscoverAccessRequests({ ...scope, targetKind, limit: 1, offset: 0 })
  const entry = discovery.data?.entries.find((candidate) => candidate.state === 'requestable')
  if (!discovery.isSuccess || !discovery.data.enabled || !entry) return null
  return (
    <RequestAccessAction
      scope={scope}
      target={entry.target}
      label={entry.label}
      pendingRequestId={entry.pendingRequestId}
      pendingRequestByAnother={entry.pendingRequestByAnother}
      edge={edge}
    />
  )
}
