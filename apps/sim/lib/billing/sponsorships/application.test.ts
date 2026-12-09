import type { AdminPrincipal } from '@sim/auth/principal'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { issueSponsorship } from '@/lib/billing/sponsorships/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const { mockIssueSponsoredTeam, mockIssueEnterpriseProvisioning } = vi.hoisted(() => ({
  mockIssueSponsoredTeam: vi.fn(),
  mockIssueEnterpriseProvisioning: vi.fn(),
}))

vi.mock('@/lib/billing/sponsorships/team-issue', () => ({
  issueSponsoredTeam: mockIssueSponsoredTeam,
}))
vi.mock('@/lib/billing/enterprise-provisioning', () => ({
  issueEnterpriseProvisioning: mockIssueEnterpriseProvisioning,
}))

const input = {
  terms: {
    plan: 'pro_for_teams' as const,
    ownerUserId: 'owner-1',
    seats: 3,
    endsAt: '2027-03-01T00:00:00.000Z',
    workspaceIds: [],
    invitations: [],
  },
  requester: { requestedByEmail: 'ops@sim.ai', requestedByUserId: null },
}

function adminPrincipal(access: AdminPrincipal['access']): AdminPrincipal {
  return { kind: 'admin', credential: { kind: 'service', credentialId: 'cred-1' }, access }
}

describe('issueSponsorship', () => {
  beforeEach(() => {
    mockIssueSponsoredTeam.mockResolvedValue({ operationId: 'op-1' })
  })

  it('refuses a read-only Admin credential before issuing anything', async () => {
    const issuing = issueSponsorship.execute({ principal: adminPrincipal('read'), input })

    await expect(issuing).rejects.toBeInstanceOf(OrchestrationError)
    await expect(issuing).rejects.toMatchObject({ code: 'forbidden' })
    expect(mockIssueSponsoredTeam).not.toHaveBeenCalled()
  })

  it('refuses a principal that is not a platform administrator', async () => {
    const issuing = issueSponsorship.execute({
      principal: createSessionPrincipal({ userId: 'user-1' }),
      input,
    })

    await expect(issuing).rejects.toMatchObject({ code: 'forbidden' })
    expect(mockIssueSponsoredTeam).not.toHaveBeenCalled()
  })

  it('issues a sponsored Team for a full-access Admin credential', async () => {
    const result = await issueSponsorship.execute({ principal: adminPrincipal('write'), input })

    expect(result).toEqual({ plan: 'pro_for_teams', issued: { operationId: 'op-1' } })
  })
})
