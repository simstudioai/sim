import type Stripe from 'stripe'
import { describe, expect, it } from 'vitest'
import {
  assertNoCompetingEnterpriseIssuance,
  assertNoUnresolvedEnterpriseIssuance,
  deriveEnterpriseOperationStatus,
  EnterpriseIssuanceInProgressError,
  enterpriseMetadataIntentMatchesStripeSubscription,
  enterpriseOperationMatchesStripeSubscription,
  enterpriseProvisionPayloadSchema,
  isEnterpriseOperationUnresolved,
  resolveEnterpriseMetadataIntent,
} from '@/lib/billing/enterprise-outbox'

const payload = enterpriseProvisionPayloadSchema.parse({
  version: 1,
  request: {
    requestKey: 'enterprise-v3:owner-1:org-1:10000:20000:5:1250',
    ownerUserId: 'owner-1',
    organizationId: 'org-1',
    requestedByEmail: 'admin@sim.ai',
    requestedByUserId: 'admin-1',
    invoiceAmountCents: 10000,
    billingInterval: 'month',
    usageLimitCredits: 20000,
    seats: 5,
    concurrencyLimit: 1250,
    pausePaymentCollection: false,
  },
  retryRevision: 0,
  stripeProgress: {},
})

function stripeSubscription(
  options: {
    itemCount?: number
    quantity?: number
    currency?: string
    amount?: number
    interval?: string
    intervalCount?: number
    collectionMethod?: string
    daysUntilDue?: number
    metadata?: Record<string, string>
    pauseCollection?: { behavior: 'keep_as_draft'; resumes_at: number | null } | null
    cancelAt?: number | null
    discounts?: unknown[]
  } = {}
): Stripe.Subscription {
  const price = {
    currency: options.currency ?? 'usd',
    unit_amount: options.amount ?? 10000,
    recurring: {
      interval: options.interval ?? 'month',
      interval_count: options.intervalCount ?? 1,
    },
  }
  const item = { quantity: options.quantity ?? 1, price }
  return {
    collection_method: options.collectionMethod ?? 'send_invoice',
    days_until_due: options.daysUntilDue ?? 30,
    pause_collection: options.pauseCollection ?? null,
    cancel_at: options.cancelAt ?? null,
    discounts: options.discounts ?? [],
    items: { data: Array.from({ length: options.itemCount ?? 1 }, () => item) },
    metadata: {
      invoiceAmountCents: '10000',
      usageLimitCredits: '20000',
      seats: '5',
      concurrencyLimit: '1250',
      ...options.metadata,
    },
  } as unknown as Stripe.Subscription
}

describe('Enterprise outbox operation state', () => {
  it('treats the transactional webhook marker as dominant over worker status', () => {
    const applied = {
      ...payload,
      applicationResult: {
        appliedAt: '2026-07-09T12:00:00.000Z',
        subscriptionId: 'sub_1',
      },
    }
    expect(deriveEnterpriseOperationStatus('processing', applied)).toBe('applied')
    expect(isEnterpriseOperationUnresolved('dead_letter', applied)).toBe(false)
  })

  it('rejects zero-cent invoices and malformed checkpoint state', () => {
    expect(
      enterpriseProvisionPayloadSchema.safeParse({
        ...payload,
        request: { ...payload.request, invoiceAmountCents: 0 },
      }).success
    ).toBe(false)
    expect(
      enterpriseProvisionPayloadSchema.safeParse({
        ...payload,
        stripeProgress: { subscriptionId: '' },
      }).success
    ).toBe(false)
  })
})

describe('Enterprise issuance Stripe-term correlation', () => {
  it('accepts only the exact requested invoice shape and metadata', () => {
    expect(
      enterpriseOperationMatchesStripeSubscription(payload, stripeSubscription(), 'org-1')
    ).toBe(true)
  })

  it.each([
    ['two items', { itemCount: 2 }],
    ['quantity two', { quantity: 2 }],
    ['wrong currency', { currency: 'eur' }],
    ['wrong amount', { amount: 20000 }],
    ['wrong interval', { interval: 'year' }],
    ['wrong interval count', { intervalCount: 2 }],
    ['automatic collection', { collectionMethod: 'charge_automatically' }],
    ['wrong due terms', { daysUntilDue: 14 }],
    ['wrong usage limit', { metadata: { usageLimitCredits: '999' } }],
    ['wrong seats', { metadata: { seats: '6' } }],
    ['wrong concurrency', { metadata: { concurrencyLimit: '999' } }],
  ] as const)('rejects %s', (_name, options) => {
    expect(
      enterpriseOperationMatchesStripeSubscription(payload, stripeSubscription(options), 'org-1')
    ).toBe(false)
  })

  const sponsorshipEndsAt = '2027-03-01T00:00:00.000Z'
  const sponsoredPayload = {
    ...payload,
    version: 3 as const,
    request: { ...payload.request, sponsorshipEndsAt },
  }
  const sponsorshipCoupon = {
    id: 'sim_sponsorship_100',
    percent_off: 100,
    duration: 'forever',
    valid: true,
  }
  const sponsoredTerms = {
    metadata: { sponsored: 'true', sponsorshipEndsAt },
    cancelAt: Date.parse(sponsorshipEndsAt) / 1000,
    discounts: [{ coupon: sponsorshipCoupon }],
  }

  it('accepts a sponsored pilot carrying its marker, end date, coupon and cancel_at', () => {
    expect(
      enterpriseOperationMatchesStripeSubscription(
        sponsoredPayload,
        stripeSubscription(sponsoredTerms),
        'org-1'
      )
    ).toBe(true)
  })

  it.each([
    ['no sponsored marker', { metadata: { sponsorshipEndsAt } }],
    [
      'another end date',
      { metadata: { sponsored: 'true', sponsorshipEndsAt: '2027-04-01T00:00:00.000Z' } },
    ],
    ['no cancel_at', { cancelAt: null }],
    ['a later cancel_at', { cancelAt: Date.parse(sponsorshipEndsAt) / 1000 + 86_400 }],
    ['no coupon', { discounts: [] }],
    ['an unexpanded discount', { discounts: ['di_1'] }],
    ['another coupon', { discounts: [{ coupon: { ...sponsorshipCoupon, id: 'other' } }] }],
    ['a partial coupon', { discounts: [{ coupon: { ...sponsorshipCoupon, percent_off: 50 } }] }],
    [
      'a second discount',
      { discounts: [{ coupon: sponsorshipCoupon }, { coupon: sponsorshipCoupon }] },
    ],
  ] as const)('rejects a sponsored pilot with %s', (_name, change) => {
    expect(
      enterpriseOperationMatchesStripeSubscription(
        sponsoredPayload,
        stripeSubscription({ ...sponsoredTerms, ...change }),
        'org-1'
      )
    ).toBe(false)
  })

  it('rejects a paid contract whose Stripe subscription is marked sponsored', () => {
    expect(
      enterpriseOperationMatchesStripeSubscription(
        payload,
        stripeSubscription(sponsoredTerms),
        'org-1'
      )
    ).toBe(false)
  })
})

describe('Enterprise configuration Stripe-term correlation', () => {
  const configurationPayload = {
    subscriptionId: 'sub-local',
    revision: 2,
    deliveryRevision: 1,
    metadata: { seats: 7, reportingPeriodAnchorDate: '2026-08-01', monthlyPrice: null },
    terms: { invoiceAmountCents: 12000, billingInterval: 'year' as const },
    stripeProgress: {},
  }

  function configuredSubscription(metadata: Record<string, string> = {}): Stripe.Subscription {
    return stripeSubscription({
      amount: 12000,
      interval: 'year',
      metadata: {
        seats: '7',
        reportingPeriodAnchorDate: '2026-08-01',
        simConfigOperationId: 'config-2',
        simConfigRevision: '2',
        simConfigDeliveryRevision: '1',
        ...metadata,
      },
    })
  }

  it('requires the exact desired metadata, delivery marker, and billing terms', () => {
    expect(
      enterpriseMetadataIntentMatchesStripeSubscription(
        configurationPayload,
        'config-2',
        configuredSubscription()
      )
    ).toBe(true)
    expect(
      enterpriseMetadataIntentMatchesStripeSubscription(
        configurationPayload,
        'config-2',
        configuredSubscription({ seats: '8' })
      )
    ).toBe(false)
  })
})

function executorReturning(rows: unknown[]) {
  const chain = {
    from: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: async () => rows,
  }
  return { select: () => chain } as never
}

describe('Enterprise metadata intent admission state', () => {
  it('uses the lower of applied and unapplied desired seats', async () => {
    const state = await resolveEnterpriseMetadataIntent(
      executorReturning([
        {
          id: 'config-2',
          status: 'pending',
          payload: {
            subscriptionId: 'sub-local',
            revision: 2,
            metadata: { seats: 7 },
          },
        },
      ]),
      'sub-local',
      { seats: '10', simConfigRevision: '1', simConfigOperationId: 'config-1' }
    )

    expect(state.hasUnappliedIntent).toBe(true)
    expect(state.effectiveSeatCapacity).toBe(7)
    expect(state.configurationUpdate).toEqual({
      id: 'config-2',
      status: 'pending',
      requestedMetadata: { seats: 7 },
      requestedTerms: null,
      providerAccepted: false,
      error: null,
    })
  })

  it('falls back to applied seats for a dead-lettered intent', async () => {
    const state = await resolveEnterpriseMetadataIntent(
      executorReturning([
        {
          id: 'config-2',
          status: 'dead_letter',
          payload: {
            subscriptionId: 'sub-local',
            revision: 2,
            metadata: { seats: 7 },
          },
        },
      ]),
      'sub-local',
      { seats: '10', simConfigRevision: '1', simConfigOperationId: 'config-1' }
    )

    expect(state.hasUnappliedIntent).toBe(false)
    expect(state.effectiveSeatCapacity).toBe(10)
    expect(state.configurationUpdate).toEqual({
      id: 'config-2',
      status: 'failed',
      requestedMetadata: { seats: 7 },
      requestedTerms: null,
      providerAccepted: false,
      error: null,
    })
  })

  it('releases a legacy commercial-term intent after Stripe confirms it was not applied', async () => {
    const state = await resolveEnterpriseMetadataIntent(
      executorReturning([
        {
          id: 'config-2',
          status: 'pending',
          payload: {
            subscriptionId: 'sub-local',
            revision: 2,
            metadata: {
              seats: 7,
              reportingPeriodAnchorDate: '2026-05-01',
            },
            terms: { invoiceAmountCents: 500_00, billingInterval: 'year' },
            commercialTermsRetiredAt: '2026-08-01T00:00:00.000Z',
          },
        },
      ]),
      'sub-local',
      { seats: '10', simConfigRevision: '1', simConfigOperationId: 'config-1' }
    )

    expect(state.hasUnappliedIntent).toBe(false)
    expect(state.effectiveSeatCapacity).toBe(10)
    expect(state.configurationUpdate).toEqual({
      id: 'config-2',
      status: 'failed',
      requestedMetadata: {
        seats: 7,
        reportingPeriodAnchorDate: '2026-05-01',
      },
      requestedTerms: { invoiceAmountCents: 500_00, billingInterval: 'year' },
      providerAccepted: false,
      error:
        'Enterprise commercial-term updates are no longer supported. Submit a reporting-period change instead.',
    })
  })

  it('keeps a Stripe-accepted legacy commercial-term intent fail-closed', async () => {
    const state = await resolveEnterpriseMetadataIntent(
      executorReturning([
        {
          id: 'config-2',
          status: 'dead_letter',
          payload: {
            subscriptionId: 'sub-local',
            revision: 2,
            metadata: { seats: 7 },
            terms: { invoiceAmountCents: 500_00, billingInterval: 'year' },
            acknowledgement: {
              startedAt: '2026-08-01T00:00:00.000Z',
              deadlineAt: '2026-08-01T00:30:00.000Z',
            },
          },
        },
      ]),
      'sub-local',
      { seats: '10', simConfigRevision: '1', simConfigOperationId: 'config-1' }
    )

    expect(state.hasUnappliedIntent).toBe(true)
    expect(state.effectiveSeatCapacity).toBe(7)
    expect(state.configurationUpdate).toMatchObject({
      id: 'config-2',
      status: 'failed',
      requestedTerms: { invoiceAmountCents: 500_00, billingInterval: 'year' },
      providerAccepted: true,
    })
  })

  it('fails closed when the newest desired metadata payload is malformed', async () => {
    await expect(
      resolveEnterpriseMetadataIntent(
        executorReturning([{ id: 'config-bad', status: 'pending', payload: { revision: 3 } }]),
        'sub-local',
        { seats: '10' }
      )
    ).rejects.toThrow('config-bad is invalid')
  })
})

describe('Enterprise issuance reservation guard', () => {
  it('blocks competing entitlement mutations until webhook application is recorded', async () => {
    await expect(
      assertNoUnresolvedEnterpriseIssuance(
        executorReturning([{ id: 'operation-1', status: 'completed', payload }]),
        'org-1'
      )
    ).rejects.toBeInstanceOf(EnterpriseIssuanceInProgressError)
  })

  it('allows only the correlated Stripe callback for the same unresolved operation', async () => {
    const executor = executorReturning([{ id: 'operation-1', status: 'completed', payload }])
    await expect(
      assertNoCompetingEnterpriseIssuance(executor, 'org-1', 'operation-1')
    ).resolves.toBeUndefined()

    await expect(
      assertNoCompetingEnterpriseIssuance(
        executorReturning([{ id: 'operation-1', status: 'completed', payload }]),
        'org-1',
        'different-operation'
      )
    ).rejects.toBeInstanceOf(EnterpriseIssuanceInProgressError)
  })
})
