import { db } from '@sim/db'
import { credentialGroupsCredentialsMock } from '@sim/testing/mocks/credential-groups-credentials.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockRequireActableMember } = vi.hoisted(() => ({ mockRequireActableMember: vi.fn() }))
vi.mock('@/lib/credential-groups/credentials', () => credentialGroupsCredentialsMock)
vi.mock('@/lib/internal/principals/standing', () => ({
  requireActableMember: mockRequireActableMember,
}))

import { resolveSlackSearchMember } from '@/ee/slack-search/application/identity'

const limit = vi.fn()
const resolve = () =>
  resolveSlackSearchMember({
    appKind: 'shared',
    organizationId: 'org1',
    teamId: 'T1',
    slackUserId: 'U1',
    email: 'alice@example.com',
  })
beforeEach(() => {
  const query = { from: vi.fn(), innerJoin: vi.fn(), where: vi.fn(), limit }
  query.from.mockReturnValue(query)
  query.innerJoin.mockReturnValue(query)
  query.where.mockReturnValue(query)
  vi.mocked(db.select).mockReturnValue(query as ReturnType<typeof db.select>)
})

describe('Slack email to Sim member resolution', () => {
  it('accepts a verified current member without personal Slack enrollment', async () => {
    limit
      .mockResolvedValueOnce([{ id: 'u1', emailVerified: true }])
      .mockResolvedValueOnce([{ id: 'm1' }])
      .mockResolvedValueOnce([])
    await expect(resolve()).resolves.toBe('u1')
  })
  it.each([
    { users: [] },
    { users: [{ id: 'u1', emailVerified: false }] },
    {
      users: [
        { id: 'u1', emailVerified: true },
        { id: 'u2', emailVerified: true },
      ],
    },
  ])('refuses missing, unverified, or ambiguous accounts', async ({ users }) => {
    limit.mockResolvedValueOnce(users)
    await expect(resolve()).rejects.toThrow('verified Sim account')
    expect(limit).toHaveBeenCalledOnce()
  })
  it('refuses a matched member whose account is blocked', async () => {
    limit
      .mockResolvedValueOnce([{ id: 'u1', emailVerified: true }])
      .mockResolvedValueOnce([{ id: 'm1' }])
      .mockResolvedValueOnce([])
    mockRequireActableMember.mockRejectedValueOnce(new Error('blocked or suspended'))
    await expect(resolve()).rejects.toThrow('blocked or suspended')
  })
  it('refuses a user removed from the organization', async () => {
    limit.mockResolvedValueOnce([{ id: 'u1', emailVerified: true }]).mockResolvedValueOnce([])
    await expect(resolve()).rejects.toThrow('verified Sim account')
  })
  it('refuses a Slack identity already linked to another person', async () => {
    limit
      .mockResolvedValueOnce([{ id: 'u1', emailVerified: true }])
      .mockResolvedValueOnce([{ id: 'm1' }])
      .mockResolvedValueOnce([{ subjectId: 'U1', userId: 'u2' }])
    await expect(resolve()).rejects.toThrow('verified Sim account')
  })
  it('propagates a database failure without guessing an identity', async () => {
    limit.mockRejectedValueOnce(new Error('database unavailable'))
    await expect(resolve()).rejects.toThrow('database unavailable')
  })
})
