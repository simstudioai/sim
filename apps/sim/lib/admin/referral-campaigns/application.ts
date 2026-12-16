import { createLogger } from '@sim/logger'
import type Stripe from 'stripe'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { adminReferralCampaignOperations } from '@/lib/admin/referral-campaigns/operations'
import type {
  AdminV1PromoCode,
  AdminV1ReferralCampaignAppliesTo,
  AdminV1ReferralCampaignDuration,
} from '@/lib/api/contracts/v1/admin'
import { isPro, isTeam } from '@/lib/billing/plan-helpers'
import { getPlans } from '@/lib/billing/plans'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const logger = createLogger('AdminReferralCampaigns')

function formatPromoCode(promo: {
  id: string
  code: string
  coupon: {
    id: string
    name: string | null
    percent_off: number | null
    duration: string
    duration_in_months: number | null
    applies_to?: { products: string[] }
  }
  max_redemptions: number | null
  expires_at: number | null
  active: boolean
  times_redeemed: number
  created: number
}): AdminV1PromoCode {
  return {
    id: promo.id,
    code: promo.code,
    couponId: promo.coupon.id,
    name: promo.coupon.name ?? '',
    percentOff: promo.coupon.percent_off ?? 0,
    duration: promo.coupon.duration,
    durationInMonths: promo.coupon.duration_in_months,
    appliesToProductIds: promo.coupon.applies_to?.products ?? null,
    maxRedemptions: promo.max_redemptions,
    expiresAt: promo.expires_at ? new Date(promo.expires_at * 1000).toISOString() : null,
    active: promo.active,
    timesRedeemed: promo.times_redeemed,
    createdAt: new Date(promo.created * 1000).toISOString(),
  }
}

/**
 * Resolves appliesTo values to unique Stripe product IDs. Broad categories ('pro', 'team') match
 * every tier; specific plan names ('pro_6000', 'team_25000') match exactly.
 */
async function resolveProductIds(
  stripe: Stripe,
  targets: AdminV1ReferralCampaignAppliesTo[]
): Promise<string[]> {
  const broadMatchers: Record<string, (name: string) => boolean> = { pro: isPro, team: isTeam }
  const priceIds: string[] = []
  for (const plan of getPlans()) {
    const matches = targets.some((target) => {
      const matcher = broadMatchers[target]
      return matcher ? matcher(plan.name) : plan.name === target
    })
    if (!matches) continue
    if (plan.priceId) priceIds.push(plan.priceId)
    if (plan.annualDiscountPriceId) priceIds.push(plan.annualDiscountPriceId)
  }

  const results = await Promise.allSettled(
    priceIds.map(async (priceId) => {
      const price = await stripe.prices.retrieve(priceId)
      return typeof price.product === 'string' ? price.product : price.product.id
    })
  )

  const failures = results.filter((r) => r.status === 'rejected')
  if (failures.length > 0) {
    logger.error('Failed to resolve all Stripe products for appliesTo', {
      failed: failures.length,
      total: priceIds.length,
    })
    throw new Error('Could not resolve all Stripe products for the specified plan categories.')
  }

  const productIds = new Set<string>()
  for (const r of results) {
    if (r.status === 'fulfilled') productIds.add(r.value)
  }
  return [...productIds]
}

function isStripeInvalidRequest(error: unknown): error is Error {
  return (
    error instanceof Error &&
    'type' in error &&
    (error as { type: unknown }).type === 'StripeInvalidRequestError'
  )
}

interface ListReferralCampaignsInput {
  limit: number
  starting_after?: string
  active?: boolean
}

export const listAdminReferralCampaigns = defineAdminUseCase(
  adminReferralCampaignOperations.list,
  async ({ input }: AdminUseCaseArgs<ListReferralCampaignsInput>) => {
    const stripe = requireStripeClient()
    const listParams: Stripe.PromotionCodeListParams = { limit: input.limit }
    if (input.starting_after) listParams.starting_after = input.starting_after
    if (input.active !== undefined) listParams.active = input.active

    const promoCodes = await stripe.promotionCodes.list(listParams)
    const data = promoCodes.data.map(formatPromoCode)
    return {
      data,
      hasMore: promoCodes.has_more,
      ...(data.length > 0 ? { nextCursor: data[data.length - 1].id } : {}),
    }
  }
)

interface CreateReferralCampaignInput {
  name: string
  percentOff: number
  code?: string | null
  duration: AdminV1ReferralCampaignDuration
  durationInMonths?: number
  maxRedemptions?: number | null
  expiresAt?: string | null
  appliesTo?: AdminV1ReferralCampaignAppliesTo[] | null
}

/**
 * Creates a Stripe coupon and its promotion code, deleting the coupon when the code cannot be
 * created. A request Stripe rejects is the caller's 400.
 */
export const createAdminReferralCampaign = defineAdminUseCase(
  adminReferralCampaignOperations.create,
  async ({ input }: AdminUseCaseArgs<CreateReferralCampaignInput>) => {
    try {
      return { data: await createPromotionCode(input) }
    } catch (error) {
      if (isStripeInvalidRequest(error)) {
        logger.warn('Stripe rejected promotion code request', { error: error.message })
        throw new OrchestrationError('validation', error.message)
      }
      throw error
    }
  }
)

async function createPromotionCode(input: CreateReferralCampaignInput): Promise<AdminV1PromoCode> {
  const stripe = requireStripeClient()
  const { name, percentOff, code, duration, durationInMonths, maxRedemptions, expiresAt } = input
  const appliesTo = input.appliesTo ?? undefined

  let appliesToProducts: string[] | undefined
  if (appliesTo?.length) {
    appliesToProducts = await resolveProductIds(stripe, appliesTo)
    if (appliesToProducts.length === 0) {
      throw new OrchestrationError(
        'validation',
        'Could not resolve any Stripe products for the specified plan categories. Ensure price IDs are configured.'
      )
    }
  }

  const coupon = await stripe.coupons.create({
    name: name.trim(),
    percent_off: percentOff,
    duration,
    ...(duration === 'repeating' ? { duration_in_months: durationInMonths } : {}),
    ...(appliesToProducts ? { applies_to: { products: appliesToProducts } } : {}),
  })

  let promoCode: Stripe.PromotionCode
  try {
    promoCode = await stripe.promotionCodes.create({
      coupon: coupon.id,
      ...(code ? { code: code.trim().toUpperCase() } : {}),
      ...(maxRedemptions ? { max_redemptions: maxRedemptions } : {}),
      ...(expiresAt ? { expires_at: Math.floor(new Date(expiresAt).getTime() / 1000) } : {}),
    })
  } catch (promoError) {
    try {
      await stripe.coupons.del(coupon.id)
    } catch (cleanupError) {
      logger.error('Failed to clean up orphaned coupon after promo code creation failed', {
        couponId: coupon.id,
        cleanupError,
      })
    }
    throw promoError
  }

  logger.info('Created Stripe promotion code', {
    promoCodeId: promoCode.id,
    code: promoCode.code,
    couponId: coupon.id,
    percentOff,
    duration,
    ...(appliesTo ? { appliesTo } : {}),
  })

  return formatPromoCode(promoCode)
}
