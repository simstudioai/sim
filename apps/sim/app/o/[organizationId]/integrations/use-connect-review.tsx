'use client'

import { useState } from 'react'
import type { MemberIntegration } from '@/lib/credential-groups/member-integrations'
import { ConnectOAuthModal } from '@/app/workspace/[workspaceId]/components/connect-oauth-modal'

interface ConnectReviewTarget {
  name: string
  icon: MemberIntegration['icon']
  /** What the connection asks the provider for; absent when there is nothing to review. */
  consent: MemberIntegration['consent']
  /** Starts the connection once the viewer has reviewed the access. */
  onConnect: () => void
}

/**
 * Review-then-connect for an organization account: an OAuth app first shows the access it asks
 * for, and Continue starts the connection; an app with nothing to review starts at once. Shared
 * by organization Connect and Home's account widgets. Render `reviewModal` beside the trigger.
 */
export function useConnectReview() {
  const [reviewing, setReviewing] = useState<ConnectReviewTarget | null>(null)
  const requestConnect = (target: ConnectReviewTarget) =>
    target.consent ? setReviewing(target) : target.onConnect()
  const reviewModal = reviewing?.consent && (
    <ConnectOAuthModal
      mode='reauthorize'
      open
      onOpenChange={(open) => {
        if (!open) setReviewing(null)
      }}
      providerId={reviewing.consent.providerId}
      requiredScopes={reviewing.consent.scopes}
      serviceName={reviewing.name}
      serviceIcon={reviewing.icon}
      onConnect={reviewing.onConnect}
    />
  )
  return { requestConnect, reviewModal }
}
