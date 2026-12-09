import { describe, expect, it } from 'vitest'
import type {
  AccountBillingDecision,
  BillingAttributionSnapshot,
} from '@/lib/billing/core/attribution'
import { runCapEnforcement } from '@/lib/billing/core/mid-run-usage'

const decision: AccountBillingDecision = {
  userId: 'user-1',
  billingEntity: { type: 'user', id: 'user-1' },
  billingPeriod: { start: '2026-07-01T00:00:00.000Z', end: '2026-08-01T00:00:00.000Z' },
}

function attributed(
  plan: string | null,
  status = 'active',
  capEnforcement?: 'strict' | 'none'
): BillingAttributionSnapshot {
  return {
    payerSubscription: plan
      ? {
          id: 'sub-1',
          referenceId: 'user-1',
          plan,
          status,
          seats: null,
          periodStart: null,
          periodEnd: null,
          ...(capEnforcement ? { capEnforcement } : {}),
        }
      : null,
  } as BillingAttributionSnapshot
}

describe('runCapEnforcement', () => {
  it.each([
    { label: 'a free payer', payer: attributed(null), enforcement: 'strict' },
    { label: 'a trial', payer: attributed('pro_6000', 'trialing'), enforcement: 'strict' },
    { label: 'a paid plan', payer: attributed('pro_6000'), enforcement: 'none' },
    {
      label: 'a self-serve Enterprise contract',
      payer: attributed('enterprise', 'active', 'none'),
      enforcement: 'none',
    },
    {
      label: 'an Enterprise contract admitted before the field existed',
      payer: attributed('enterprise'),
      enforcement: 'none',
    },
    {
      label: 'a sponsorship on a paid plan',
      payer: attributed('team_6000', 'active', 'strict'),
      enforcement: 'strict',
    },
  ])('judges $label on an attributed run', ({ payer, enforcement }) => {
    expect(runCapEnforcement(payer)).toBe(enforcement)
  })

  it.each([
    {
      label: 'a trial recorded at admission, despite its subscription',
      payer: { ...decision, payerSubscriptionId: 'sub-1', payerBillsOverage: false },
      enforcement: 'strict',
    },
    {
      label: 'a paid plan recorded at admission',
      payer: { ...decision, payerSubscriptionId: 'sub-1', payerBillsOverage: true },
      enforcement: 'none',
    },
    {
      label: 'an older decision with a subscription',
      payer: { ...decision, payerSubscriptionId: 'sub-1' },
      enforcement: 'none',
    },
    { label: 'an older decision without one', payer: decision, enforcement: 'strict' },
  ])('judges $label on a direct-v1 run', ({ payer, enforcement }) => {
    expect(runCapEnforcement(payer)).toBe(enforcement)
  })
})
