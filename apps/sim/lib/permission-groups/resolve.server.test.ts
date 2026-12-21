import { permissionGroup } from '@sim/db/schema'
import { queueTableRows, resetDbChainMock, resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import {
  billingSubscriptionMock,
  billingSubscriptionMockFns,
} from '@sim/testing/mocks/billing-subscription.mock'
import { permissionsMock, permissionsMockFns } from '@sim/testing/mocks/permissions.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbOrTx } from '@/lib/db/types'

vi.mock('@/lib/billing/core/subscription', () => billingSubscriptionMock)

vi.mock('@/lib/workspaces/permissions/utils', () => permissionsMock)

import {
  getUserPermissionConfig,
  getUserPermissionConfigForOrganization,
  isOrganizationPermissionRegimeActive,
  resolvePersonalKeyAccess,
  resolveVerifiedUserAccessControlContext,
} from '@/lib/permission-groups/resolve.server'

const { mockIsOrganizationGovernanceActive } = billingSubscriptionMockFns
const { mockGetWorkspaceWithOwner } = permissionsMockFns

const ORGANIZATION_ID = 'org-1'
const USER_ID = 'user-1'
const WORKSPACE_ID = 'workspace-1'

/**
 * Stands in for the entitlement resolver's two regimes: it answers `false` for
 * the lenient default — which is exactly what a swallowed billing outage looks
 * like — and rejects only for a caller that asked to throw. A resolution path
 * that drops the `'throw'` argument therefore reads the outage as "not
 * entitled" and these tests go red.
 */
function entitlementReadFails(): void {
  mockIsOrganizationGovernanceActive.mockRejectedValue(new Error('billing database unavailable'))
}

describe('permission-group resolution under a failed entitlement read', () => {
  beforeEach(() => {
    setEnvFlags({ isHosted: true, isAccessControlEnabled: true })
    mockGetWorkspaceWithOwner.mockResolvedValue({ organizationId: ORGANIZATION_ID })
  })

  afterAll(resetEnvFlagsMock)

  /**
   * `config: null` is not a stricter answer — it means every capability allowed
   * and every allowlist off. Resolving it from a billing-read failure would
   * turn the whole regime off for the request, so the failure has to surface.
   */
  it('rejects rather than resolving an unrestricted context for a verified workspace', async () => {
    entitlementReadFails()

    await expect(
      resolveVerifiedUserAccessControlContext(USER_ID, WORKSPACE_ID, ORGANIZATION_ID, {
        grants: true,
      })
    ).rejects.toThrow('billing database unavailable')
    expect(mockIsOrganizationGovernanceActive).toHaveBeenCalledWith(ORGANIZATION_ID)
  })

  it('rejects rather than resolving a null config from the workspace-lookup path', async () => {
    entitlementReadFails()

    await expect(getUserPermissionConfig(USER_ID, WORKSPACE_ID, { grants: true })).rejects.toThrow(
      'billing database unavailable'
    )
  })

  it('rejects rather than resolving a null config for the organization-addressed path', async () => {
    entitlementReadFails()

    await expect(getUserPermissionConfigForOrganization(ORGANIZATION_ID, null)).rejects.toThrow(
      'billing database unavailable'
    )
    expect(mockIsOrganizationGovernanceActive).toHaveBeenCalledWith(ORGANIZATION_ID)
  })

  /**
   * The fail-closed policy must not turn a genuine plan lapse into an error:
   * an organization that simply is not on the plan still resolves to an
   * inactive context.
   */
  it('still resolves an inactive context when the organization is genuinely unentitled', async () => {
    mockIsOrganizationGovernanceActive.mockResolvedValue(false)

    await expect(
      resolveVerifiedUserAccessControlContext(USER_ID, WORKSPACE_ID, ORGANIZATION_ID, {
        grants: true,
      })
    ).resolves.toEqual({
      organizationId: ORGANIZATION_ID,
      entitled: false,
      permissionGroup: null,
      config: null,
    })
    await expect(getUserPermissionConfigForOrganization(ORGANIZATION_ID, null)).resolves.toBeNull()
  })

  it('ignores a group left behind by an organization that is no longer entitled', async () => {
    mockIsOrganizationGovernanceActive.mockResolvedValue(false)
    queueTableRows(permissionGroup, [
      { id: 'group-1', name: 'Stale', isDefault: true, config: { hideTablesTab: true } },
    ])

    await expect(
      resolveVerifiedUserAccessControlContext(null, WORKSPACE_ID, ORGANIZATION_ID, {
        grants: false,
      })
    ).resolves.toMatchObject({ entitled: false, permissionGroup: null, config: null })
  })

  it('rechecks entitlement on the caller transaction after an unentitled preflight', async () => {
    const executor = {} as DbOrTx
    mockIsOrganizationGovernanceActive.mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    await expect(isOrganizationPermissionRegimeActive(ORGANIZATION_ID)).resolves.toBe(false)
    await expect(isOrganizationPermissionRegimeActive(ORGANIZATION_ID, executor)).resolves.toBe(
      true
    )
    expect(mockIsOrganizationGovernanceActive).toHaveBeenLastCalledWith(ORGANIZATION_ID, executor)
  })

  it('propagates a transaction entitlement read failure instead of disabling restrictions', async () => {
    const executor = {} as DbOrTx
    entitlementReadFails()

    await expect(isOrganizationPermissionRegimeActive(ORGANIZATION_ID, executor)).rejects.toThrow(
      'billing database unavailable'
    )
    expect(mockIsOrganizationGovernanceActive).toHaveBeenCalledWith(ORGANIZATION_ID, executor)
  })

  it('allows the Search API where permission groups are not in force, and never from a failed read', async () => {
    mockIsOrganizationGovernanceActive.mockResolvedValue(false)
    await expect(resolvePersonalKeyAccess(USER_ID, ORGANIZATION_ID)).resolves.toMatchObject({
      searchApiGranted: true,
    })

    mockIsOrganizationGovernanceActive.mockResolvedValue(true)
    setEnvFlags({ isHosted: false, isAccessControlEnabled: false })
    await expect(resolvePersonalKeyAccess(USER_ID, ORGANIZATION_ID)).resolves.toMatchObject({
      searchApiGranted: true,
    })

    setEnvFlags({ isHosted: true, isAccessControlEnabled: true })
    entitlementReadFails()
    await expect(resolvePersonalKeyAccess(USER_ID, ORGANIZATION_ID)).rejects.toThrow(
      'billing database unavailable'
    )
  })
})

/**
 * The rows stand for the organization's default group, the only group that decides account-level
 * access; `scoped-keys.integration.ts` proves grants and workspace groups in PostgreSQL.
 */
describe('who may create a personal key for the General API', () => {
  const withheld = { hideApiKeysTab: true }

  beforeEach(() => {
    resetDbChainMock()
    setEnvFlags({ isHosted: true, isAccessControlEnabled: true })
    mockIsOrganizationGovernanceActive.mockResolvedValue(true)
  })

  afterAll(resetEnvFlagsMock)

  it('allows them when the organization has no default group', async () => {
    queueTableRows(permissionGroup, [])
    await expect(resolvePersonalKeyAccess(USER_ID, ORGANIZATION_ID)).resolves.toMatchObject({
      generalScopesGranted: true,
      searchApiGranted: false,
    })
  })

  it('follows the default group, which keeps every other rule too', async () => {
    queueTableRows(permissionGroup, [
      { id: 'default', name: 'Default', config: { ...withheld, hideCopilot: true } },
    ])
    const access = await resolvePersonalKeyAccess(USER_ID, ORGANIZATION_ID)
    expect(access.generalScopesGranted).toBe(false)
    expect(access.config).toMatchObject({ hideApiKeysTab: true, hideCopilot: true })
    expect(access.searchApiGranted).toBe(false)
  })

  it('gives the Search API when the default group turns it on', async () => {
    queueTableRows(permissionGroup, [
      { id: 'default', name: 'Default', config: { ...withheld, allowSearchApi: true } },
    ])
    await expect(resolvePersonalKeyAccess(USER_ID, ORGANIZATION_ID)).resolves.toMatchObject({
      generalScopesGranted: false,
      searchApiGranted: true,
    })
  })

  it('allows them where permission groups govern nothing', async () => {
    mockIsOrganizationGovernanceActive.mockResolvedValue(false)
    await expect(resolvePersonalKeyAccess(USER_ID, ORGANIZATION_ID)).resolves.toMatchObject({
      generalScopesGranted: true,
    })
  })
})
