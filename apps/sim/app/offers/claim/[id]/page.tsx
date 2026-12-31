import { Suspense } from 'react'
import type { Metadata } from 'next'
import { isSelfServeRegistrationClosed } from '@/lib/core/config/env-flags'
import InviteLoading from '@/app/invite/[id]/loading'
import SubscriptionOfferClaim from '@/app/offers/claim/[id]/subscription-offer-claim'

export const metadata: Metadata = {
  title: 'Claim your plan',
  referrer: 'no-referrer',
  robots: { index: false },
}

export const dynamic = 'force-dynamic'

export default function SubscriptionOfferClaimPage() {
  return (
    <Suspense fallback={<InviteLoading />}>
      <SubscriptionOfferClaim registrationDisabled={isSelfServeRegistrationClosed} />
    </Suspense>
  )
}
