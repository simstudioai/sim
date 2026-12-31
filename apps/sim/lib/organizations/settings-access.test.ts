import { member } from '@sim/db/schema'
import { dbChainMockFns, queueTableRows, resetDbChainMock } from '@sim/testing'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import {
  canOpenOrganizationSettingsSection,
  getOrganizationSettingsAccess,
} from '@/lib/organizations/settings-access'

afterAll(resetDbChainMock)

describe('organization settings access', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it.each([
    { role: 'owner', isAdmin: true },
    { role: 'admin', isAdmin: true },
    { role: 'member', isAdmin: false },
  ])('derives $role access from the route organization membership', async ({ role, isAdmin }) => {
    queueTableRows(member, [{ role, seatClass: 'platform' }])

    await expect(getOrganizationSettingsAccess('organization-route', 'viewer')).resolves.toEqual({
      role,
      seatClass: 'platform',
      isMember: true,
      isAdmin,
    })
    expect(dbChainMockFns.where).toHaveBeenCalledWith({
      type: 'and',
      conditions: [
        { type: 'eq', left: member.organizationId, right: 'organization-route' },
        { type: 'eq', left: member.userId, right: 'viewer' },
      ],
    })
  })

  it('rejects users without membership in the route organization', async () => {
    await expect(getOrganizationSettingsAccess('organization-route', 'viewer')).resolves.toEqual({
      role: null,
      seatClass: 'platform',
      isMember: false,
      isAdmin: false,
    })
  })

  it('allows recovery only for current members of the target organization', async () => {
    queueTableRows(member, [{ role: 'member' }])
    await expect(
      canOpenOrganizationSettingsSection('organization-route', 'viewer', 'recently-deleted')
    ).resolves.toBe(true)
    queueTableRows(member, [])
    await expect(
      canOpenOrganizationSettingsSection('organization-route', 'viewer', 'recently-deleted')
    ).resolves.toBe(false)
  })

  it('fails closed when a stored membership has a non-canonical role', async () => {
    queueTableRows(member, [{ role: 'billing-owner' }])

    await expect(getOrganizationSettingsAccess('organization-route', 'viewer')).rejects.toThrow(
      'Invalid role'
    )
  })

  it('allows members to view the roster but reserves control-plane sections for admins', async () => {
    queueTableRows(member, [{ role: 'member' }])
    await expect(
      canOpenOrganizationSettingsSection('organization-route', 'viewer', 'members')
    ).resolves.toBe(true)

    queueTableRows(member, [{ role: 'member' }])
    await expect(
      canOpenOrganizationSettingsSection('organization-route', 'viewer', 'sso')
    ).resolves.toBe(false)
  })
})
