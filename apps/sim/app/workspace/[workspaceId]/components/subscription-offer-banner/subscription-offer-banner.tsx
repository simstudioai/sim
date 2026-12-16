'use client'

import { Banner } from '@sim/emcn'
import { useRouter } from 'next/navigation'
import { SUBSCRIPTION_OFFER_PLAN_NAMES } from '@/lib/api/contracts/subscription-offers'
import { useSession } from '@/lib/auth/client'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { usePendingSubscriptionOffers } from '@/hooks/queries/subscription-offers'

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
      text={`Your ${SUBSCRIPTION_OFFER_PLAN_NAMES[offer.plan]} plan${target} is waiting for you.`}
      actionLabel='Review offer'
      onAction={() => router.push(`/offers/claim/${encodeURIComponent(offer.id)}`)}
    />
  )
}
