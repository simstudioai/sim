import { dbChainMockFns, resetDbChainMock } from '@sim/testing'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import {
  getMemberOrganizationId,
  invalidateMembershipCache,
  membershipCacheTtlMs,
  NEGATIVE_MEMBERSHIP_CACHE_TTL_MS,
} from '@/lib/auth/security-policy'

afterAll(resetDbChainMock)

/** The row the team-membership read selects. */
function teamMembershipRow(organizationId: string) {
  return { organizationId, memberId: 'member-1', role: 'member', kind: 'team' }
}

describe('membershipCacheTtlMs', () => {
  /**
   * The asymmetry is a security property: a cached `null` lets a user dodge a
   * new org's policy until it expires, and they can join through paths this
   * codebase never sees (Better Auth SSO JIT provisioning). A positive result
   * only changes through leave/transfer, which invalidate explicitly.
   */
  it('expires a non-member result far sooner than a member one', () => {
    expect(membershipCacheTtlMs(null)).toBe(NEGATIVE_MEMBERSHIP_CACHE_TTL_MS)
    expect(membershipCacheTtlMs(null)).toBeLessThan(membershipCacheTtlMs('org-1'))
  })
})

describe('getMemberOrganizationId', () => {
  beforeEach(() => {
    resetDbChainMock()
    invalidateMembershipCache('user-1')
  })

  it('serves a repeat lookup from cache instead of re-reading membership', async () => {
    dbChainMockFns.limit.mockResolvedValue([teamMembershipRow('org-1')])

    await expect(getMemberOrganizationId('user-1')).resolves.toBe('org-1')
    await expect(getMemberOrganizationId('user-1')).resolves.toBe('org-1')

    expect(dbChainMockFns.limit).toHaveBeenCalledTimes(1)
  })

  /** `null` is a real answer, not a miss — re-querying every time would defeat the cache. */
  it('caches a non-member result too', async () => {
    dbChainMockFns.limit.mockResolvedValue([])

    await expect(getMemberOrganizationId('user-1')).resolves.toBeNull()
    await expect(getMemberOrganizationId('user-1')).resolves.toBeNull()

    expect(dbChainMockFns.limit).toHaveBeenCalledTimes(1)
  })

  it('re-reads after an explicit invalidation', async () => {
    dbChainMockFns.limit.mockResolvedValue([teamMembershipRow('org-1')])
    await expect(getMemberOrganizationId('user-1')).resolves.toBe('org-1')

    invalidateMembershipCache('user-1')
    dbChainMockFns.limit.mockResolvedValue([teamMembershipRow('org-2')])

    await expect(getMemberOrganizationId('user-1')).resolves.toBe('org-2')
    expect(dbChainMockFns.limit).toHaveBeenCalledTimes(2)
  })

  it('treats a failed read as org-less without caching it', async () => {
    dbChainMockFns.limit.mockRejectedValueOnce(new Error('database unavailable'))
    await expect(getMemberOrganizationId('user-1')).resolves.toBeNull()

    dbChainMockFns.limit.mockResolvedValue([teamMembershipRow('org-1')])
    await expect(getMemberOrganizationId('user-1')).resolves.toBe('org-1')
  })

  it('returns null for an absent user without touching the database', async () => {
    await expect(getMemberOrganizationId(null)).resolves.toBeNull()
    expect(dbChainMockFns.limit).not.toHaveBeenCalled()
  })
})
