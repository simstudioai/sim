import { describe, expect, it } from 'vitest'
import { billingPolicy } from '@/lib/billing/subscriptions/policy'

describe('billingPolicy', () => {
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
})
