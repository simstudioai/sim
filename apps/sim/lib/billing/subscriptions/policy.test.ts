import { describe, expect, it } from 'vitest'
import {
  type BillingPolicy,
  type BillingPolicySponsorship,
  type BillingPolicySubscription,
  billingPolicy,
} from '@/lib/billing/subscriptions/policy'

const contract = {
  plan: 'enterprise',
  referenceId: 'org-1',
  seats: '5',
  invoiceAmountCents: '100000',
}
const selfServeContract = { ...contract, selfServe: 'true', seatPriceCents: '2500' }

/** A sponsorship row as stored, with the fields the policy does not read. */
function sponsorship(
  kind: 'team' | 'enterprise',
  state: { continuedAt?: Date; endRequestedAt?: Date } = {}
): BillingPolicySponsorship {
  const row = {
    kind,
    seats: 3,
    continuedAt: state.continuedAt ?? null,
    endRequestedAt: state.endRequestedAt ?? null,
  }
  return row
}

const allowed = {
  checkout: true,
  restore: true,
  cancelAtPeriodEnd: true,
  portal: true,
  attachPersonalPlan: true,
  adminSelfServe: true,
}
const refused = {
  checkout: false,
  restore: false,
  cancelAtPeriodEnd: false,
  portal: false,
  attachPersonalPlan: false,
  adminSelfServe: false,
}

interface Row {
  label: string
  subscription: BillingPolicySubscription | null
  sponsorship: BillingPolicySponsorship | null
  expected: Pick<
    BillingPolicy,
    'sponsorship' | 'overage' | 'creditCountsTowardLimit' | 'seats' | 'capEnforcement' | 'changes'
  >
}

const rows: Row[] = [
  {
    label: 'a sponsored Team spends credit, holds its seats and is capped mid-run',
    subscription: { plan: 'team_6000', status: 'active' },
    sponsorship: sponsorship('team'),
    expected: {
      sponsorship: 'team',
      overage: 'credit',
      creditCountsTowardLimit: true,
      seats: 'fixed',
      capEnforcement: 'strict',
      changes: { ...refused, switchPlan: false },
    },
  },
  {
    label: 'a sponsored Enterprise pilot bills nothing and keeps its credit for a contract',
    subscription: { plan: 'enterprise', status: 'active', metadata: selfServeContract },
    sponsorship: sponsorship('enterprise'),
    expected: {
      sponsorship: 'enterprise',
      overage: 'none',
      creditCountsTowardLimit: false,
      seats: 'fixed',
      capEnforcement: 'strict',
      changes: { ...refused, switchPlan: false },
    },
  },
  {
    label: 'a sponsorship an admin asked to end still governs until Stripe ends it',
    subscription: { plan: 'team_6000', status: 'active' },
    sponsorship: sponsorship('team', { endRequestedAt: new Date('2026-12-01T00:00:00Z') }),
    expected: {
      sponsorship: 'team',
      overage: 'credit',
      creditCountsTowardLimit: true,
      seats: 'fixed',
      capEnforcement: 'strict',
      changes: { ...refused, switchPlan: false },
    },
  },
  {
    label: 'a sponsorship on a subscription that ended no longer governs',
    subscription: { plan: 'team_6000', status: 'canceled' },
    sponsorship: sponsorship('team'),
    expected: {
      sponsorship: null,
      overage: 'invoice',
      creditCountsTowardLimit: true,
      seats: 'on-demand',
      capEnforcement: 'none',
      changes: { ...allowed, switchPlan: true },
    },
  },
  {
    label: 'a Team that continued on paid is billed like any paid Team',
    subscription: { plan: 'team_6000', status: 'active' },
    sponsorship: sponsorship('team', { continuedAt: new Date('2026-12-01T00:00:00Z') }),
    expected: {
      sponsorship: null,
      overage: 'invoice',
      creditCountsTowardLimit: true,
      seats: 'on-demand',
      capEnforcement: 'none',
      changes: { ...allowed, switchPlan: true },
    },
  },
  {
    label: 'an Enterprise contract holds seats and usage to its terms but is not capped mid-run',
    subscription: { plan: 'enterprise', status: 'active', metadata: contract },
    sponsorship: null,
    expected: {
      sponsorship: null,
      overage: 'none',
      creditCountsTowardLimit: true,
      seats: 'fixed',
      capEnforcement: 'none',
      changes: { ...allowed, switchPlan: false },
    },
  },
  {
    label: 'a self-serve Enterprise contract invoices overage and trues up seats',
    subscription: { plan: 'enterprise', status: 'active', metadata: selfServeContract },
    sponsorship: null,
    expected: {
      sponsorship: null,
      overage: 'invoice',
      creditCountsTowardLimit: true,
      seats: 'baseline',
      capEnforcement: 'none',
      changes: { ...allowed, switchPlan: false },
    },
  },
  {
    label: 'a paid Team invoices overage and follows membership',
    subscription: { plan: 'team_6000', status: 'active' },
    sponsorship: null,
    expected: {
      sponsorship: null,
      overage: 'invoice',
      creditCountsTowardLimit: true,
      seats: 'on-demand',
      capEnforcement: 'none',
      changes: { ...allowed, switchPlan: true },
    },
  },
  {
    label: 'a trial is capped and bills no overage',
    subscription: { plan: 'pro_6000', status: 'trialing' },
    sponsorship: null,
    expected: {
      sponsorship: null,
      overage: 'none',
      creditCountsTowardLimit: true,
      seats: 'on-demand',
      capEnforcement: 'strict',
      changes: { ...allowed, switchPlan: true },
    },
  },
  {
    label: 'the free plan is capped and bills no overage',
    subscription: null,
    sponsorship: null,
    expected: {
      sponsorship: null,
      overage: 'none',
      creditCountsTowardLimit: true,
      seats: 'on-demand',
      capEnforcement: 'strict',
      changes: { ...allowed, switchPlan: true },
    },
  },
]

describe('billingPolicy', () => {
  it.each(rows)('$label', ({ subscription, sponsorship, expected }) => {
    expect(billingPolicy(subscription, sponsorship)).toMatchObject(expected)
  })

  it('only allows usage limit editing for active usable subscriptions', () => {
    const editable = (subscription: { plan: string; status: string }) =>
      billingPolicy(subscription, null).usageLimitEditable

    expect(editable({ plan: 'pro_4000', status: 'active' })).toBe(true)
    expect(editable({ plan: 'team_8000', status: 'active' })).toBe(true)

    expect(editable({ plan: 'pro_4000', status: 'past_due' })).toBe(false)
    expect(editable({ plan: 'team_8000', status: 'past_due' })).toBe(false)
    expect(editable({ plan: 'enterprise', status: 'active' })).toBe(false)
    expect(editable({ plan: 'free', status: 'active' })).toBe(false)
  })

  it('never lets a sponsorship edit its own limit', () => {
    const policy = billingPolicy({ plan: 'team_6000', status: 'active' }, sponsorship('team'))
    expect(policy.usageLimitEditable).toBe(false)
  })
})
