import { db } from '@sim/db'
import {
  credentialGroup,
  organizationSearchIntegration,
  permissionGroup,
  permissions,
  project,
  resourcePolicy,
  workspace,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { toArray, toRecord } from '@sim/utils/object'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chatId,
  credentialId,
  docsCredentialId,
  groupId,
  jiraCredentialId,
  organizationId,
  ownerId,
  registerToolPermissionsFixture,
  salesforceCredentialId,
  secondCredentialId,
} from '@/lib/assistant-actions/tool-permissions.test-helpers'
import { requireOrganizationAccountsWorkspaceAccess } from '@/lib/credential-groups/application/organization-workspace-access'
import { buildOrganizationAccountAccessPolicy } from '@/lib/credential-groups/application/workspace-access-policy'
import type { OrganizationAccountWorkspaceGrant } from '@/lib/credential-groups/workspace-grants'
import { filterWorkspaceAccountCredentials } from '@/lib/credentials/application/workspace-account-visibility'
import { loadCopilotSearchIntegrations } from '@/lib/mothership/application/load-search-integrations'

vi.hoisted(() => {
  Object.assign(process.env, {
    JIRA_CLIENT_ID: 'assistant-fixture-client',
    JIRA_CLIENT_SECRET: 'assistant-fixture-client-secret',
    GOOGLE_CLIENT_ID: 'assistant-google-fixture-client',
    GOOGLE_CLIENT_SECRET: 'assistant-google-fixture-secret',
    SALESFORCE_CLIENT_ID: 'assistant-salesforce-fixture-client',
    SALESFORCE_CLIENT_SECRET: 'assistant-salesforce-fixture-secret',
  })
})

registerToolPermissionsFixture()

/**
 * An organization's connected accounts are usable in a workspace only where the Access tab
 * allows it. An organization agent turn runs integrations in a workspace it names, so it must be
 * offered only accounts some workspace of the person's may use, and where.
 */
describe('organization account workspace access in the chat inventory', () => {
  const projectId = generateId()
  /** The person is a member; the Access tab may allow it. */
  const allowedWorkspaceId = generateId()
  /** The person is a member; the Access tab never allows it. */
  const refusedWorkspaceId = generateId()
  /** Allowed for every account, but the person is not a member. */
  const foreignWorkspaceId = generateId()
  const policyId = generateId()
  const defaultGroupId = generateId()

  const setPolicy = async (grants: OrganizationAccountWorkspaceGrant[]) => {
    await db.delete(resourcePolicy).where(eq(resourcePolicy.id, policyId))
    await db.insert(resourcePolicy).values({
      id: policyId,
      organizationId,
      resourceType: 'credential_group',
      resourceId: groupId,
      document: buildOrganizationAccountAccessPolicy(groupId, grants),
    })
  }
  const load = async (actionAccountScope?: 'organization' | 'workspace') =>
    toRecord(
      JSON.parse(
        await loadCopilotSearchIntegrations({
          userIsActing: true,
          organizationId,
          userId: ownerId,
          chatId,
          messageId: generateId(),
          actionAccountScope,
        })
      )
    )
  const inventory = async (actionAccountScope?: 'organization' | 'workspace') =>
    toArray((await load(actionAccountScope)).actionAccounts).map(toRecord)
  const accountIds = (accounts: Record<string, unknown>[]) =>
    accounts.map((account) => account.credentialId)
  const accessContext = (workspaceId: string) => ({
    workspaceId,
    workspaceOrganizationId: organizationId,
    organizationId,
    credentialGroupId: groupId,
  })

  beforeAll(async () => {
    await db
      .insert(project)
      .values({ id: projectId, name: 'Access fixture', ownerId, organizationId })
    await db.insert(workspace).values(
      [allowedWorkspaceId, refusedWorkspaceId, foreignWorkspaceId].map((id) => ({
        id,
        projectId,
        name: 'Access fixture',
        ownerId,
        billedAccountUserId: ownerId,
        organizationId,
        workspaceMode: 'organization' as const,
      }))
    )
    await db.insert(permissions).values(
      [allowedWorkspaceId, refusedWorkspaceId].map((entityId) => ({
        id: generateId(),
        entityType: 'workspace' as const,
        entityId,
        userId: ownerId,
        permissionType: 'write' as const,
      }))
    )
  })

  afterEach(async () => {
    await db.delete(resourcePolicy).where(eq(resourcePolicy.id, policyId))
  })

  afterAll(async () => {
    const workspaceIds = [allowedWorkspaceId, refusedWorkspaceId, foreignWorkspaceId]
    await db.delete(permissions).where(inArray(permissions.entityId, workspaceIds))
    await db.delete(workspace).where(inArray(workspace.id, workspaceIds))
    await db.delete(project).where(eq(project.id, projectId))
  })

  it('offers an agent turn no account that the Access tab refuses in every workspace', async () => {
    await setPolicy([])
    const assistant = await inventory()
    expect(accountIds(assistant)).toContain(jiraCredentialId)
    expect(await inventory('workspace')).toEqual([])
  })

  it('tells an agent turn, and only an agent turn, where action accounts may be used', async () => {
    await setPolicy([])
    expect((await load('workspace')).connectionGuidance).toContain(
      "listed in its workspaceIds; a workspace's own credentials are not limited"
    )
    expect((await load()).connectionGuidance).not.toContain('workspaceIds')
  })

  it('keeps the organization-level Assistant and Search inventory as it was', async () => {
    await setPolicy([])
    const before = await inventory()
    await setPolicy([{ workspaceId: allowedWorkspaceId, access: { mode: 'all' } }])
    expect(await inventory()).toEqual(before)
    expect(await inventory('organization')).toEqual(before)
    expect(before.every((account) => !('workspaceIds' in account))).toBe(true)
  })

  it('lists only the allowed workspaces the person belongs to, per provider', async () => {
    await setPolicy([
      {
        workspaceId: allowedWorkspaceId,
        access: { mode: 'selected', credentialTypes: ['oauth:jira'] },
      },
      { workspaceId: foreignWorkspaceId, access: { mode: 'all' } },
    ])
    const assistant = await inventory()
    const agent = await inventory('workspace')
    expect(agent).toEqual([
      {
        ...assistant.find((account) => account.credentialId === jiraCredentialId),
        workspaceIds: [allowedWorkspaceId],
      },
    ])
    expect(accountIds(assistant)).toEqual(
      expect.arrayContaining([docsCredentialId, salesforceCredentialId])
    )
  })

  it('lists every member workspace the Access tab allows for an account', async () => {
    await setPolicy([
      { workspaceId: allowedWorkspaceId, access: { mode: 'all' } },
      { workspaceId: refusedWorkspaceId, access: { mode: 'all' } },
    ])
    const agent = await inventory('workspace')
    expect(agent.find((account) => account.credentialId === jiraCredentialId)).toMatchObject({
      workspaceIds: [allowedWorkspaceId, refusedWorkspaceId].sort(),
    })
    /** Gmail is not a Search source here, so only an agent turn is offered those accounts. */
    expect(accountIds(agent).sort()).toEqual(
      [...accountIds(await inventory()), credentialId, secondCredentialId].sort()
    )
  })

  describe.each([
    [
      'limited to people with a grant',
      () =>
        db.insert(permissionGroup).values({
          id: defaultGroupId,
          organizationId,
          name: 'Everyone',
          createdBy: ownerId,
          isDefault: true,
          config: { allowedSearchSources: [] },
        }),
    ],
    [
      'removed',
      () =>
        db
          .update(organizationSearchIntegration)
          .set({ approved: false })
          .where(
            and(
              eq(organizationSearchIntegration.organizationId, organizationId),
              eq(organizationSearchIntegration.connectorType, 'jira')
            )
          ),
    ],
  ])('when the Search source is %s', (_case, withhold) => {
    beforeEach(async () => {
      await setPolicy([{ workspaceId: allowedWorkspaceId, access: { mode: 'all' } }])
      await withhold()
    })

    afterEach(async () => {
      await db.delete(permissionGroup).where(eq(permissionGroup.id, defaultGroupId))
      await db
        .update(credentialGroup)
        .set({ status: 'active' })
        .where(eq(credentialGroup.id, groupId))
    })

    it('still offers an agent turn the account, and not the Assistant', async () => {
      expect(accountIds(await inventory('workspace'))).toContain(jiraCredentialId)
      expect(accountIds(await inventory())).not.toContain(jiraCredentialId)
    })

    it('offers an agent turn nothing once the account group is disabled', async () => {
      await db
        .update(credentialGroup)
        .set({ status: 'disabled' })
        .where(eq(credentialGroup.id, groupId))
      expect(await inventory('workspace')).toEqual([])
    })
  })

  it('lets an allowed workspace use the account and tells a refused one how to get access', async () => {
    await setPolicy([
      {
        workspaceId: allowedWorkspaceId,
        access: { mode: 'selected', credentialTypes: ['oauth:jira'] },
      },
    ])
    await expect(
      requireOrganizationAccountsWorkspaceAccess(accessContext(allowedWorkspaceId), 'oauth:jira')
    ).resolves.toMatchObject({ resource: { id: groupId } })
    const refusal = requireOrganizationAccountsWorkspaceAccess(
      accessContext(refusedWorkspaceId),
      'oauth:jira'
    )
    await expect(refusal).rejects.toMatchObject({
      code: 'forbidden',
      message:
        "This workspace can't use the organization's Jira accounts. An organization admin can allow it in organization settings under Connected account groups → Access.",
    })
    await expect(
      requireOrganizationAccountsWorkspaceAccess(accessContext(refusedWorkspaceId))
    ).rejects.toThrow("This workspace can't use the organization's connected accounts.")
  })

  it('still keeps accounts that are not organization accounts in every workspace', async () => {
    await setPolicy([])
    const personal = { id: generateId(), type: 'oauth', providerId: 'jira' }
    const organizationAccount = { id: jiraCredentialId, type: 'managed_oauth', providerId: 'jira' }
    expect(
      await filterWorkspaceAccountCredentials(
        {
          workspaceId: refusedWorkspaceId,
          workspaceOrganizationId: organizationId,
          allowPersonalApiKeys: false,
        },
        [personal, organizationAccount]
      )
    ).toEqual([personal])
  })
})
