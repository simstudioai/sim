'use client'

import type { AccessRequestScope } from '@/lib/api/contracts/access-requests'
import { RequestAccessAction } from '@/ee/access-requests/components/request-access-action'
import { useDiscoverAccessRequests } from '@/hooks/queries/access-requests'

interface CreditLimitRequestActionProps {
  scope: AccessRequestScope
  /** A member's own credit cap, or the workspace's credit budget. */
  targetKind: 'usage_limit' | 'workspace_usage_limit'
}

/**
 * Offers a request for a higher credit limit once the server confirms the viewer can request one:
 * a member under a cap, or a workspace admin under a budget. A transient rate limit never becomes
 * a request.
 */
export function CreditLimitRequestAction({ scope, targetKind }: CreditLimitRequestActionProps) {
  const discovery = useDiscoverAccessRequests({ ...scope, targetKind, limit: 1, offset: 0 })
  const entry = discovery.data?.entries.find((candidate) => candidate.state === 'requestable')
  if (!discovery.isSuccess || !discovery.data.enabled || !entry) return null
  return (
    <RequestAccessAction
      scope={scope}
      target={entry.target}
      label={entry.label}
      pendingRequestId={entry.pendingRequestId}
    />
  )
}
