/** @vitest-environment node */
import { describe, expect, it } from 'vitest'
import { resolveSponsoredContext } from '@/lib/billing/sponsorships/context'

const startsAt = new Date('2026-12-01T12:00:00.000Z')
const endsAt = new Date('2026-12-04T12:00:00.000Z')
const sponsorship = {
  id: 'award',
  organizationId: 'org',
  status: 'active' as const,
  startsAt,
  endsAt,
  tier: 'team_6000',
  seatCap: 7,
  revision: 1,
}

describe('org-scoped sponsorship access', () => {
  it('denies at the exact end without waiting for an expiry job', () => {
    const result = resolveSponsoredContext({ organizationId: 'org', sponsorship, now: endsAt })
    expect(result).toMatchObject({ kind: 'unavailable', reason: 'sponsorship_expired' })
    expect(
      resolveSponsoredContext({
        organizationId: 'org',
        sponsorship,
        now: new Date(endsAt.getTime() - 1),
      })
    ).toMatchObject({ kind: 'sponsored', validUntil: endsAt })
  })
  it('never applies an organization benefit to personal or another organization work', () => {
    expect(resolveSponsoredContext({ organizationId: null, sponsorship, now: startsAt })).toEqual({
      kind: 'unaffected',
    })
    expect(
      resolveSponsoredContext({ organizationId: 'other', sponsorship, now: startsAt })
    ).toEqual({ kind: 'unaffected' })
  })
  it('rechecks extensions while keeping the original allowance anchor', () => {
    const result = resolveSponsoredContext({
      organizationId: 'org',
      sponsorship: { ...sponsorship, endsAt: new Date('2026-12-10T12:00:00Z'), revision: 2 },
      now: endsAt,
    })
    expect(result).toMatchObject({
      kind: 'sponsored',
      allowanceAnchor: startsAt,
      revision: 2,
      seatCap: 7,
      tier: 'team_6000',
    })
  })
  it('refuses future or revoked access even when dates would otherwise allow it', () => {
    expect(
      resolveSponsoredContext({
        organizationId: 'org',
        sponsorship,
        now: new Date(startsAt.getTime() - 1),
      })
    ).toMatchObject({ kind: 'unavailable', reason: 'sponsorship_not_started' })
    expect(
      resolveSponsoredContext({
        organizationId: 'org',
        sponsorship: { ...sponsorship, status: 'revoked' },
        now: startsAt,
      })
    ).toMatchObject({ kind: 'unavailable', reason: 'sponsorship_revoked' })
  })
})
