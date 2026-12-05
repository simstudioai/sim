import { describe, expect, it } from 'vitest'
import {
  sponsoredUsageHeadroom,
  sponsorshipUsagePeriod,
} from '@/lib/billing/sponsorships/allowance'

describe('sponsorship allowance calendar', () => {
  const anchor = new Date('2026-01-31T12:34:56.789Z')
  it('retains the original anchor across a short month and exact rollover', () => {
    expect(sponsorshipUsagePeriod(anchor, new Date('2026-02-28T12:34:56.788Z'))).toMatchObject({
      start: anchor,
      end: new Date('2026-02-28T12:34:56.789Z'),
    })
    expect(sponsorshipUsagePeriod(anchor, new Date('2026-02-28T12:34:56.789Z'))).toMatchObject({
      start: new Date('2026-02-28T12:34:56.789Z'),
      end: new Date('2026-03-31T12:34:56.789Z'),
    })
  })
  it('cannot reset from an access extension or clip a ledger window to expiry', () => {
    expect(sponsorshipUsagePeriod(anchor, new Date('2026-02-10Z'))).toEqual(
      sponsorshipUsagePeriod(anchor, new Date('2026-02-20Z'))
    )
    expect(() => sponsorshipUsagePeriod(anchor, new Date('2026-01-01Z'))).toThrow()
  })
})

describe('sponsored credit admission math', () => {
  const input = {
    usageAfterRefresh: 160,
    includedUsageDollars: 100,
    creditsApplied: '50',
    absorbedOverage: '10',
    creditBalance: '0',
    configuredUsageLimit: '1000',
  }
  it('stops at exhausted included/credit headroom even if configured spending is higher', () => {
    expect(sponsoredUsageHeadroom(input)).toEqual({
      currentUsage: 150,
      limit: 150,
      isExceeded: true,
    })
  })
  it('does not charge forgiven excess to a later grant', () => {
    expect(sponsoredUsageHeadroom({ ...input, creditBalance: '20' })).toEqual({
      currentUsage: 150,
      limit: 170,
      isExceeded: false,
    })
  })
  it('retains the organization spending cap above its included allowance floor', () => {
    expect(
      sponsoredUsageHeadroom({ ...input, creditBalance: '100', configuredUsageLimit: '140' })
    ).toEqual({ currentUsage: 150, limit: 140, isExceeded: true })
  })
})
