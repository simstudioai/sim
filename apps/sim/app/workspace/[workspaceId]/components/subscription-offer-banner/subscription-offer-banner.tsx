'use client'

import { Banner } from '@sim/emcn'
import { useRouter } from 'next/navigation'
import type { PendingSubscriptionOffer } from '@/lib/api/contracts/subscription-offers'
import { useSession } from '@/lib/auth/client'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { usePendingSubscriptionOffers } from '@/hooks/queries/subscription-offers'

const PLAN_NAMES: Record<PendingSubscriptionOffer['plan'], string> = {
  pro_for_teams: 'Pro for Teams',
  max_for_teams: 'Max for Teams',
  enterprise: 'Enterprise',
}

/** Tells a signed-in user that a plan was offered to their verified email, and links to claim it. */
export function SubscriptionOfferBanner() {
  const router = useRouter()
  const { data: session } = useSession()
  const { billingEnabled } = useDeploymentShape()
  // Offers are matched to a verified email, so an unverified viewer never has one to see.
  const viewerId =
    billingEnabled && session?.user?.emailVerified && !session.session?.impersonatedBy
      ? session.user.id
      : null
  const { data } = usePendingSubscriptionOffers(viewerId)
  const offer = data?.offers[0]
  if (!offer) return null

  const target = offer.organizationName ? ` for ${offer.organizationName}` : ''
  return (
    <Banner
      text={`A ${PLAN_NAMES[offer.plan]} plan${target} is waiting for you.`}
      actionLabel='Review offer'
      onAction={() => router.push(`/offers/claim/${encodeURIComponent(offer.id)}`)}
    />
  )
}
