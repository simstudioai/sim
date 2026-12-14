import { db } from '@sim/db'
import { dbChainMockFns, resetDbChainMock } from '@sim/testing'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ForbiddenOperationError } from '@/lib/core/application'

vi.unmock('@sim/db/schema')
vi.unmock('drizzle-orm')

const { mockDeploymentEnabled, mockEntitled } = vi.hoisted(() => ({
  mockDeploymentEnabled: vi.fn(),
  mockEntitled: vi.fn(),
}))
vi.mock('@/ee/scim/lib/entitlement', () => ({
  isScimDeploymentEnabled: mockDeploymentEnabled,
  isScimEntitledForOrganization: mockEntitled,
}))

import {
  assertInviteeNotScimManaged,
  assertMembershipNotScimManaged,
  listDirectoryManagedMemberIds,
} from '@/ee/scim/lib/managed-membership'

const params = { organizationId: 'org-1', userId: 'user-1', executor: db }

function queueProbe(managed: boolean) {
  dbChainMockFns.from.mockResolvedValueOnce([{ managed }])
}

describe('assertMembershipNotScimManaged', () => {
  beforeEach(() => {
    resetDbChainMock()
    mockDeploymentEnabled.mockReturnValue(true)
    mockEntitled.mockResolvedValue(true)
  })

  it('refuses a change to a member the directory manages', async () => {
    queueProbe(true)
    const failure = await assertMembershipNotScimManaged(params).catch((error) => error)
    expect(failure).toBeInstanceOf(ForbiddenOperationError)
    expect(failure.detailCode).toBe('SCIM_MANAGED_MEMBERSHIP')
  })

  it('lets the change through once the organization can no longer sync', async () => {
    queueProbe(true)
    mockEntitled.mockResolvedValue(false)
    await expect(assertMembershipNotScimManaged(params)).resolves.toBeUndefined()
    expect(mockEntitled).toHaveBeenCalledWith('org-1', db)
  })
})

describe('assertInviteeNotScimManaged', () => {
  beforeEach(() => {
    mockEntitled.mockResolvedValue(true)
  })

  it('refuses an invitation to someone the directory provisions', async () => {
    await expect(
      assertInviteeNotScimManaged({ organizationId: 'org-1', managed: true })
    ).rejects.toMatchObject({ detailCode: 'SCIM_MANAGED_MEMBERSHIP' })
  })

  it('allows the invitation once the directory can no longer sync', async () => {
    mockEntitled.mockResolvedValue(false)
    await expect(
      assertInviteeNotScimManaged({ organizationId: 'org-1', managed: true })
    ).resolves.toBeUndefined()
  })
})

describe('listDirectoryManagedMemberIds', () => {
  it('keeps members listed as managed when the plan cannot be read', async () => {
    resetDbChainMock()
    mockDeploymentEnabled.mockReturnValue(true)
    mockEntitled.mockRejectedValue(new Error('Billing is unavailable'))
    dbChainMockFns.where.mockResolvedValueOnce([{ userId: 'user-1' }])

    await expect(listDirectoryManagedMemberIds('org-1')).resolves.toEqual(new Set(['user-1']))
  })
})
