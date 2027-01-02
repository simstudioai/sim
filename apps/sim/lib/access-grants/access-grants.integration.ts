/** Access grants against real Postgres: resolution, the request outcome, and housekeeping (SIM-1719). */

import { AuditAction, recordAudit } from '@sim/audit'
import type {
  DelegatedPrincipal,
  OAuthAccessTokenPrincipal,
  SessionPrincipal,
  WorkflowExecutionPrincipal,
} from '@sim/auth/principal'
import { parsePrincipalFields, serializePrincipalFields } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  accessGrant,
  accessGrantMember,
  auditLog,
  member,
  organization,
  outboxEvent,
  permissionAccessRequest,
  permissionGroup,
  permissionGroupWorkspace,
  permissions,
  user,
  workspace,
} from '@sim/db/schema'
import { insertAccessGrantFixture } from '@sim/db/testing/access-grant-fixtures'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createExecutorPrincipal } from '@sim/testing/factories/principal.factory'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isAccessControlEnabled: true }))
vi.mock('@sim/audit', async (original) => ({
  ...(await original<typeof import('@sim/audit')>()),
  recordAudit: vi.fn(),
}))

import {
  addAccessGrantMembers,
  createAccessGrant,
  deleteAccessGrant,
  listAccessGrants,
  listAccessItemHolders,
  readMemberEffectiveAccess,
  updateAccessGrant,
  updateAccessGrantMember,
} from '@/lib/access-grants/application/use-cases'
import { MAX_PERSONAL_ACCESS_GRANTS_PER_MEMBER } from '@/lib/access-grants/constants'
import {
  PERSONAL_ACCESS_GRANT_CAP_MESSAGE,
  removeWorkspacesFromAccessGrants,
} from '@/lib/access-grants/repository'
import { createAccessRequest } from '@/lib/access-requests/application/requests'
import {
  previewAccessRequest,
  resolveAccessRequest,
} from '@/lib/access-requests/application/review'
import { removeUserFromOrganization } from '@/lib/billing/organizations/membership'
import {
  capabilityGovernedPrincipalSubject,
  requireUserCredentialCapabilities,
} from '@/lib/core/application/workspace-authorization'
import {
  createCopilotApplicationPrincipal,
  createCopilotChatPrincipal,
  requireTrustedCopilotExecutionContext,
} from '@/lib/mothership/auth/application-delegation'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import {
  assertPermissionsAllowed,
  validatePublicApiAllowed,
} from '@/lib/permission-groups/permission-check'
import {
  getUserPermissionConfig,
  getUserPermissionConfigForOrganization,
  resolvePersonalKeyAccess,
  resolveVerifiedUserAccessControlContext,
} from '@/lib/permission-groups/resolve.server'
import { TABLE_DELEGATION_AUDIENCE } from '@/lib/table/application/authorization'
import { listTablesUseCase } from '@/lib/table/application/tables'
import type { ExecutionContext } from '@/executor/types'
import { executeTool } from '@/tools'

const organizationId = generateId()
const otherOrganizationId = generateId()
const workspaceId = generateId()
const otherWorkspaceId = generateId()
const foreignWorkspaceId = generateId()
const openWorkspaceId = generateId()
const adminId = generateId()
const granteeId = generateId()
const bystanderId = generateId()
const leaverId = generateId()
const foreignerId = generateId()
const outsiderId = generateId()
const defaultGroupId = generateId()
const foreignGroupId = generateId()
const openGroupId = generateId()
const people = [adminId, granteeId, bystanderId, leaverId, foreignerId, outsiderId]

const session = (userId: string): SessionPrincipal => ({
  kind: 'session',
  userId,
  sessionId: `fixture-${userId}`,
})
const admin = session(adminId)
const inFuture = () => new Date(Date.now() + 86_400_000)
const inPast = () => new Date(Date.now() - 60_000)

const DEFAULT_CONFIG = {
  hideTablesTab: true,
  hideFilesTab: true,
  hideKnowledgeBaseTab: true,
  disableKnowledgeBaseCreation: true,
  hideApiKeysTab: true,
  disableMcpTools: true,
  disableOAuthAppAccess: true,
  disablePublicApi: true,
  deniedAccessRequests: ['feature:hideKnowledgeBaseTab'],
}

async function grant(input: {
  items: string[]
  members?: { userId: string; endsAt?: Date | null }[]
  workspaceIds?: string[]
  endsAt?: Date | null
}) {
  return createAccessGrant.execute({
    principal: admin,
    input: {
      organizationId,
      name: `Grant ${generateId()}`,
      reason: 'Fixture',
      items: input.items,
      ...(input.workspaceIds ? { workspaceIds: input.workspaceIds } : { appliesEverywhere: true }),
      endsAt: input.endsAt ?? null,
      members: (input.members ?? [{ userId: granteeId }]).map((person) => ({
        userId: person.userId,
        endsAt: person.endsAt ?? null,
      })),
    },
  })
}

const workspaceConfig = (userId: string, id = workspaceId) =>
  getUserPermissionConfig(userId, id, { grants: true })
const accountConfig = (userId: string | null) =>
  getUserPermissionConfigForOrganization(organizationId, userId)

async function fileTablesRequest(userId: string) {
  const { request } = await createAccessRequest.execute({
    principal: session(userId),
    input: {
      scope: { kind: 'workspace', workspaceId },
      target: { kind: 'feature', configKey: 'hideTablesTab' },
      reason: 'Need tables',
    },
  })
  return request
}

async function readDefaultConfig() {
  const [group] = await db
    .select({ config: permissionGroup.config })
    .from(permissionGroup)
    .where(eq(permissionGroup.id, defaultGroupId))
  return group.config
}

function runContext(principal: WorkflowExecutionPrincipal | undefined): ExecutionContext {
  const context: Partial<ExecutionContext> = { principal, metadata: { duration: 0 } }
  return context as ExecutionContext
}

describe('access grants', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      people.map((id) => ({
        id,
        name: `Grant fixture ${id.slice(0, 4)}`,
        email: `${id}@access-grants.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(organization).values(
      [organizationId, otherOrganizationId].map((id) => ({
        id,
        name: 'Access grants fixture',
        slug: id,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(member).values([
      ...[adminId, granteeId, bystanderId, leaverId].map((userId) => ({
        id: generateId(),
        userId,
        organizationId,
        role: userId === adminId ? 'owner' : 'member',
        createdAt: now,
      })),
      {
        id: generateId(),
        userId: foreignerId,
        organizationId: otherOrganizationId,
        role: 'member',
        createdAt: now,
      },
    ])
    await insertWorkspaceFixture(db, [
      ...[workspaceId, otherWorkspaceId, openWorkspaceId].map((id) => ({
        id,
        name: 'Access grants fixture',
        ownerId: adminId,
        billedAccountUserId: adminId,
        organizationId,
        workspaceMode: 'organization' as const,
      })),
      {
        id: foreignWorkspaceId,
        name: 'Access grants foreign fixture',
        ownerId: foreignerId,
        billedAccountUserId: foreignerId,
        organizationId: otherOrganizationId,
        workspaceMode: 'organization' as const,
      },
    ])
    await db.insert(permissions).values(
      [granteeId, bystanderId, outsiderId].flatMap((userId) =>
        [workspaceId, otherWorkspaceId, openWorkspaceId].map((entityId) => ({
          id: generateId(),
          userId,
          entityType: 'workspace',
          entityId,
          permissionType: 'write' as const,
        }))
      )
    )
    await db.insert(permissionGroup).values([
      {
        id: defaultGroupId,
        organizationId,
        name: 'Basic',
        createdBy: adminId,
        isDefault: true,
        config: DEFAULT_CONFIG,
      },
      {
        id: openGroupId,
        organizationId,
        name: 'Open workspace',
        createdBy: adminId,
        config: {},
      },
      {
        id: foreignGroupId,
        organizationId: otherOrganizationId,
        name: 'Foreign basic',
        createdBy: foreignerId,
        isDefault: true,
        config: { hideTablesTab: true },
      },
    ])
    await db.insert(permissionGroupWorkspace).values({
      id: generateId(),
      permissionGroupId: openGroupId,
      workspaceId: openWorkspaceId,
      organizationId,
    })
  })

  afterEach(async () => {
    await db.delete(accessGrant).where(eq(accessGrant.organizationId, organizationId))
  })

  afterAll(async () => {
    await db
      .delete(permissionAccessRequest)
      .where(eq(permissionAccessRequest.organizationId, organizationId))
    await db.delete(auditLog).where(inArray(auditLog.actorId, people))
    await db
      .delete(outboxEvent)
      .where(sql`${outboxEvent.payload}->>'organizationId' = ${organizationId}`)
    await deleteWorkspaceFixture(
      db,
      inArray(workspace.id, [workspaceId, otherWorkspaceId, foreignWorkspaceId, openWorkspaceId])
    )
    await db
      .delete(organization)
      .where(inArray(organization.id, [organizationId, otherOrganizationId]))
    await db.delete(user).where(inArray(user.id, people))
  })

  it('lifts a requestable item for its member in a workspace and outside one', async () => {
    await grant({ items: ['feature:hideTablesTab'] })

    expect((await workspaceConfig(granteeId))?.hideTablesTab).toBe(false)
    expect((await accountConfig(granteeId))?.hideTablesTab).toBe(false)
    expect((await workspaceConfig(bystanderId))?.hideTablesTab).toBe(true)
    expect((await accountConfig(null))?.hideTablesTab).toBe(true)
    expect((await accountConfig(granteeId))?.hideFilesTab).toBe(true)
  })

  it('never lifts an item withheld from requests, nor one whose prerequisite is', async () => {
    const created = await grant({ items: ['feature:disableKnowledgeBaseCreation'] })

    expect(created.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'feature:disableKnowledgeBaseCreation',
          includedForKey: null,
        }),
        expect.objectContaining({
          key: 'feature:hideKnowledgeBaseTab',
          includedForKey: 'feature:disableKnowledgeBaseCreation',
        }),
      ])
    )
    const config = await workspaceConfig(granteeId)
    expect(config?.hideKnowledgeBaseTab).toBe(true)
    expect(config?.disableKnowledgeBaseCreation).toBe(true)
  })

  it('applies a workspace-scoped grant only in its workspaces', async () => {
    await grant({ items: ['feature:hideTablesTab'], workspaceIds: [workspaceId] })

    expect((await workspaceConfig(granteeId))?.hideTablesTab).toBe(false)
    expect((await workspaceConfig(granteeId, otherWorkspaceId))?.hideTablesTab).toBe(true)
    expect((await accountConfig(granteeId))?.hideTablesTab).toBe(true)
    await expect(
      grant({ items: ['api:search'], workspaceIds: [workspaceId] })
    ).rejects.toMatchObject({ code: 'validation' })
  })

  it('applies nowhere, rather than everywhere, once its last workspace is gone', async () => {
    const created = await grant({ items: ['feature:hideTablesTab'], workspaceIds: [workspaceId] })

    await db.transaction((tx) =>
      removeWorkspacesFromAccessGrants(tx, organizationId, [workspaceId])
    )

    expect((await workspaceConfig(granteeId, otherWorkspaceId))?.hideTablesTab).toBe(true)
    expect((await accountConfig(granteeId))?.hideTablesTab).toBe(true)
    const [stored] = await listAccessGrants.execute({ principal: admin, input: { organizationId } })
    expect(stored).toMatchObject({ id: created.id, appliesEverywhere: false, workspaceIds: [] })
  })

  it('stops applying when a member’s access or the whole grant ends', async () => {
    const created = await grant({
      items: ['feature:hideTablesTab'],
      members: [{ userId: granteeId, endsAt: inFuture() }],
    })
    expect((await workspaceConfig(granteeId))?.hideTablesTab).toBe(false)

    await db
      .update(accessGrantMember)
      .set({ endsAt: inPast() })
      .where(eq(accessGrantMember.grantId, created.id))
    expect((await workspaceConfig(granteeId))?.hideTablesTab).toBe(true)

    await db
      .update(accessGrantMember)
      .set({ endsAt: null })
      .where(eq(accessGrantMember.grantId, created.id))
    await db.update(accessGrant).set({ endsAt: inPast() }).where(eq(accessGrant.id, created.id))
    expect((await workspaceConfig(granteeId))?.hideTablesTab).toBe(true)
  })

  it('applies to a run only when its principal is the person, and never in another organization', async () => {
    await grant({ items: ['feature:disableMcpTools', 'feature:hideTablesTab'] })
    const gate = (ctx: ExecutionContext) =>
      assertPermissionsAllowed({ userId: granteeId, workspaceId, toolKind: 'mcp', ctx })

    await expect(gate(runContext(session(granteeId)))).resolves.toBeUndefined()
    await expect(
      gate(
        runContext({
          kind: 'system',
          serviceId: 'schedule',
          workspaceId,
        } as WorkflowExecutionPrincipal)
      )
    ).rejects.toThrow('MCP tools are not allowed')
    await expect(
      gate(
        runContext({
          kind: 'workspace_api_key',
          workspaceId,
          keyId: 'key',
          access: 'write',
        })
      )
    ).rejects.toThrow('MCP tools are not allowed')
    await expect(gate(runContext(undefined))).rejects.toThrow('MCP tools are not allowed')

    const foreign = await resolveVerifiedUserAccessControlContext(
      granteeId,
      foreignWorkspaceId,
      otherOrganizationId,
      { grants: true }
    )
    expect(foreign.config?.hideTablesTab).toBe(true)
  })

  it('gives personal key creation and Search API through a grant', async () => {
    expect(await resolvePersonalKeyAccess(granteeId, organizationId)).toMatchObject({
      generalScopesGranted: false,
      searchApiGranted: false,
    })

    await grant({ items: ['feature:hideApiKeysTab', 'api:search'] })

    expect(await resolvePersonalKeyAccess(granteeId, organizationId)).toMatchObject({
      generalScopesGranted: true,
      searchApiGranted: true,
    })
    expect(await resolvePersonalKeyAccess(bystanderId, organizationId)).toMatchObject({
      generalScopesGranted: false,
      searchApiGranted: false,
    })
  })

  it('reports each setting with the group or grant that decided it', async () => {
    const created = await grant({ items: ['feature:hideTablesTab'] })

    const access = await readMemberEffectiveAccess.execute({
      principal: admin,
      input: { organizationId, userId: granteeId, workspaceId },
    })

    expect(access.group).toMatchObject({ permissionGroupId: defaultGroupId, groupName: 'Basic' })
    expect(access.settings.find((setting) => setting.key === 'hideTablesTab')).toMatchObject({
      value: false,
      source: 'grant',
      grants: [{ grantId: created.id, reason: 'Fixture', itemKeys: ['feature:hideTablesTab'] }],
    })
    expect(access.settings.find((setting) => setting.key === 'hideFilesTab')).toMatchObject({
      value: true,
      source: 'group',
      grants: [],
    })
  })

  it('approving with the grant outcome changes no group and gives only the requester the item', async () => {
    const request = await fileTablesRequest(granteeId)
    const existing = await grant({
      items: ['feature:hideTablesTab'],
      members: [{ userId: adminId }],
    })
    const policyPreview = await previewAccessRequest.execute({
      principal: admin,
      input: { organizationId, requestId: request.id },
    })
    const preview = await previewAccessRequest.execute({
      principal: admin,
      input: { organizationId, requestId: request.id, outcome: 'grant' },
    })
    expect(preview).toMatchObject({ outcome: 'grant', canApply: true, impact: { memberCount: 1 } })
    await expect(
      resolveAccessRequest.execute({
        principal: admin,
        input: {
          organizationId,
          requestId: request.id,
          decision: {
            action: 'apply',
            expectedFingerprint: policyPreview.fingerprint,
            outcome: 'grant',
          },
        },
      })
    ).rejects.toMatchObject({ code: 'conflict' })

    const { decided } = await resolveAccessRequest.execute({
      principal: admin,
      input: {
        organizationId,
        requestId: request.id,
        decision: { action: 'apply', expectedFingerprint: preview.fingerprint, outcome: 'grant' },
      },
    })

    expect(decided[0]?.decision).toMatchObject({ outcome: 'grant', grant: { change: 'created' } })
    expect(await readDefaultConfig()).toMatchObject({ hideTablesTab: true })
    expect((await workspaceConfig(granteeId))?.hideTablesTab).toBe(false)
    expect((await workspaceConfig(granteeId, otherWorkspaceId))?.hideTablesTab).toBe(true)
    expect((await workspaceConfig(bystanderId))?.hideTablesTab).toBe(true)
    expect(await listAccessGrants.execute({ principal: admin, input: { organizationId } })).toEqual(
      [expect.objectContaining({ id: existing.id, memberCount: 1, personalUserId: null })]
    )
    const grants = await listAccessGrants.execute({
      principal: admin,
      input: { organizationId, personalUserId: granteeId },
    })
    expect(grants.find((entry) => entry.id === decided[0]?.decision?.grant?.id)).toMatchObject({
      workspaceIds: [workspaceId],
      memberCount: 1,
      items: [expect.objectContaining({ key: 'feature:hideTablesTab' })],
    })
  })

  it('shows each prerequisite a grant turns on, and records only what approval added', async () => {
    const original = await readDefaultConfig()
    await db
      .update(permissionGroup)
      .set({ config: { ...DEFAULT_CONFIG, deniedAccessRequests: [] } })
      .where(eq(permissionGroup.id, defaultGroupId))
    const approve = async (configKey: 'hideKnowledgeBaseTab' | 'disableKnowledgeBaseCreation') => {
      const { request } = await createAccessRequest.execute({
        principal: session(granteeId),
        input: {
          scope: { kind: 'workspace', workspaceId },
          target: { kind: 'feature', configKey },
          reason: 'Need knowledge bases',
        },
      })
      const preview = await previewAccessRequest.execute({
        principal: admin,
        input: { organizationId, requestId: request.id, outcome: 'grant' },
      })
      const { decided } = await resolveAccessRequest.execute({
        principal: admin,
        input: {
          organizationId,
          requestId: request.id,
          decision: { action: 'apply', expectedFingerprint: preview.fingerprint, outcome: 'grant' },
        },
      })
      return { preview, decision: decided[0]?.decision }
    }
    try {
      await approve('hideKnowledgeBaseTab')
      vi.mocked(recordAudit).mockClear()
      const { preview, decision } = await approve('disableKnowledgeBaseCreation')

      expect(preview).toMatchObject({
        grantItems: [
          { key: 'feature:disableKnowledgeBaseCreation', includedForKey: null },
          {
            key: 'feature:hideKnowledgeBaseTab',
            includedForKey: 'feature:disableKnowledgeBaseCreation',
          },
        ],
      })
      expect(decision?.grant).toMatchObject({
        change: 'items_added',
        items: ['feature:disableKnowledgeBaseCreation'],
      })
      const updated = vi
        .mocked(recordAudit)
        .mock.calls.map(([params]) => params)
        .find((params) => params.action === AuditAction.ACCESS_GRANT_UPDATED)
      expect(updated).toMatchObject({
        resourceId: decision?.grant?.id,
        metadata: { items: ['feature:disableKnowledgeBaseCreation'] },
      })
    } finally {
      await db
        .update(permissionGroup)
        .set({ config: original })
        .where(eq(permissionGroup.id, defaultGroupId))
    }
  })

  it('reuses the requester’s personal grant for their later approvals at the same place', async () => {
    const approve = async (configKey: 'hideTablesTab' | 'hideFilesTab') => {
      const { request } = await createAccessRequest.execute({
        principal: session(granteeId),
        input: {
          scope: { kind: 'workspace', workspaceId },
          target: { kind: 'feature', configKey },
          reason: 'Need it',
        },
      })
      const preview = await previewAccessRequest.execute({
        principal: admin,
        input: { organizationId, requestId: request.id, outcome: 'grant' },
      })
      return resolveAccessRequest.execute({
        principal: admin,
        input: {
          organizationId,
          requestId: request.id,
          decision: { action: 'apply', expectedFingerprint: preview.fingerprint, outcome: 'grant' },
        },
      })
    }

    const first = await approve('hideTablesTab')
    const second = await approve('hideFilesTab')

    expect(second.decided[0]?.decision?.grant).toMatchObject({
      id: first.decided[0]?.decision?.grant?.id,
      change: 'items_added',
    })
    const grants = await listAccessGrants.execute({
      principal: admin,
      input: { organizationId, personalUserId: granteeId },
    })
    expect(grants).toEqual([
      expect.objectContaining({
        personalUserId: granteeId,
        workspaceIds: [workspaceId],
        memberCount: 1,
      }),
    ])
    expect(grants[0].items.map((item) => item.key).sort()).toEqual([
      'feature:hideFilesTab',
      'feature:hideTablesTab',
    ])
    expect((await workspaceConfig(bystanderId))?.hideFilesTab).toBe(true)
  })

  it('never adds anyone else to a personal grant', async () => {
    const request = await fileTablesRequest(granteeId)
    const preview = await previewAccessRequest.execute({
      principal: admin,
      input: { organizationId, requestId: request.id, outcome: 'grant' },
    })
    const approved = await resolveAccessRequest.execute({
      principal: admin,
      input: {
        organizationId,
        requestId: request.id,
        decision: { action: 'apply', expectedFingerprint: preview.fingerprint, outcome: 'grant' },
      },
    })
    const personalId = approved.decided[0]?.decision?.grant?.id
    if (!personalId) throw new Error('Expected a personal grant')

    await expect(
      addAccessGrantMembers.execute({
        principal: admin,
        input: {
          organizationId,
          grantId: personalId,
          members: [{ userId: bystanderId, endsAt: null }],
        },
      })
    ).rejects.toThrow('A personal grant covers only the person it was made for')
    await expect(
      updateAccessGrant.execute({
        principal: admin,
        input: { organizationId, grantId: personalId, changes: { directoryGroupId: generateId() } },
      })
    ).rejects.toThrow('Use a shared grant for a directory group')
  })

  it('fulfills a grant approval without a grant when the requester already has the item', async () => {
    const request = await fileTablesRequest(granteeId)
    await grant({ items: ['feature:hideTablesTab'], workspaceIds: [workspaceId] })

    const preview = await previewAccessRequest.execute({
      principal: admin,
      input: { organizationId, requestId: request.id, outcome: 'grant' },
    })
    expect(preview).toMatchObject({ canApply: true, alreadyAvailable: true, changes: [] })
    const { decided } = await resolveAccessRequest.execute({
      principal: admin,
      input: {
        organizationId,
        requestId: request.id,
        decision: { action: 'apply', expectedFingerprint: preview.fingerprint, outcome: 'grant' },
      },
    })

    expect(decided[0]?.decision).toMatchObject({ outcome: 'grant', grant: null })
    expect(
      await listAccessGrants.execute({
        principal: admin,
        input: { organizationId, personalUserId: granteeId },
      })
    ).toEqual([])
  })

  it('says in preview when the requester has no room for another personal grant', async () => {
    const request = await fileTablesRequest(granteeId)
    await db.insert(accessGrant).values(
      Array.from({ length: MAX_PERSONAL_ACCESS_GRANTS_PER_MEMBER }, (_, index) => ({
        id: generateId(),
        organizationId,
        name: `Personal ${index}`,
        reason: 'Fixture',
        appliesEverywhere: false,
        personalUserId: granteeId,
      }))
    )

    const preview = await previewAccessRequest.execute({
      principal: admin,
      input: { organizationId, requestId: request.id, outcome: 'grant' },
    })
    expect(preview).toMatchObject({ canApply: false })
    expect(preview.unavailableReason).toBe(PERSONAL_ACCESS_GRANT_CAP_MESSAGE)
  })

  it('lists who holds an item through a personal grant only where it applies', async () => {
    const request = await fileTablesRequest(granteeId)
    const preview = await previewAccessRequest.execute({
      principal: admin,
      input: { organizationId, requestId: request.id, outcome: 'grant' },
    })
    const { decided } = await resolveAccessRequest.execute({
      principal: admin,
      input: {
        organizationId,
        requestId: request.id,
        decision: { action: 'apply', expectedFingerprint: preview.fingerprint, outcome: 'grant' },
      },
    })
    const holders = (place: string | undefined) =>
      listAccessItemHolders.execute({
        principal: admin,
        input: { organizationId, item: 'feature:hideTablesTab', workspaceId: place },
      })

    const here = await holders(workspaceId)
    expect(here.personalGrantsTruncated).toBe(false)
    expect(here.grants).toEqual([
      expect.objectContaining({
        grantId: decided[0]?.decision?.grant?.id,
        members: [expect.objectContaining({ userId: granteeId })],
      }),
    ])
    expect((await holders(otherWorkspaceId)).grants).toEqual([])
    expect((await holders(undefined)).grants).toEqual([])
  })

  it('never counts the billed account’s grants for an anonymous public call', async () => {
    /** Stored before workspace grants existed: a people grant can no longer be given this item. */
    await insertAccessGrantFixture(db, {
      organizationId,
      userIds: [adminId],
      itemKeys: ['feature:disablePublicApi'],
    })

    await expect(validatePublicApiAllowed(adminId, workspaceId, { grants: false })).rejects.toThrow(
      'Public API access is not allowed'
    )
    await expect(
      validatePublicApiAllowed(adminId, workspaceId, { grants: true })
    ).resolves.toBeUndefined()
  })

  it('counts grants outside a run only when the caller says the subject is acting', async () => {
    await grant({ items: ['feature:disableMcpTools'] })

    await expect(
      assertPermissionsAllowed({ userId: granteeId, workspaceId, toolKind: 'mcp', grants: false })
    ).rejects.toThrow('MCP tools are not allowed')
    await expect(
      assertPermissionsAllowed({ userId: granteeId, workspaceId, toolKind: 'mcp', grants: true })
    ).resolves.toBeUndefined()
  })

  it('admits a call outside a run by the person a grant names, and refuses one for a stand-in', async () => {
    await db
      .update(permissionGroup)
      .set({ config: { ...DEFAULT_CONFIG, deniedTools: ['slack_message'] } })
      .where(eq(permissionGroup.id, defaultGroupId))
    try {
      await grant({ items: ['tool:slack_message'] })
      const call = (governedSubjectHoldsGrants: boolean) =>
        executeTool(
          'slack_message',
          { channel: 'C0', text: 'hi', _context: { userId: granteeId, workspaceId } },
          {
            operationContext: {
              workflowId: '',
              userId: granteeId,
              workspaceId,
              governedUserId: granteeId,
              governedSubjectHoldsGrants,
            },
          }
        )
      const refusal = 'Tool "slack_message" is not allowed'

      expect((await call(false)).error).toContain(refusal)
      expect((await call(true)).error ?? '').not.toContain(refusal)
    } finally {
      await db
        .update(permissionGroup)
        .set({ config: DEFAULT_CONFIG })
        .where(eq(permissionGroup.id, defaultGroupId))
    }
  })

  it('never counts grants for a Chat invocation whose turn runs for a stand-in', async () => {
    await grant({ items: ['feature:disableMcpTools'] })
    const assertMcp = (userIsActing: boolean) =>
      assertPermissionsAllowed({
        userId: granteeId,
        workspaceId,
        toolKind: 'mcp',
        grants: principalHoldsGrants(
          createCopilotChatPrincipal(
            { userIsActing, userId: granteeId, workspaceId, chatId: generateId() },
            'sim:test'
          ),
          granteeId
        ),
      })

    await expect(assertMcp(true)).resolves.toBeUndefined()
    await expect(assertMcp(false)).rejects.toThrow('MCP tools are not allowed')
  })

  it('lifts a withheld feature for an acting Chat turn through the use-case funnel, never for a stand-in', async () => {
    await grant({ items: ['feature:hideTablesTab'] })
    const listTables = (userIsActing: boolean) =>
      listTablesUseCase.execute({
        principal: createCopilotChatPrincipal(
          { userIsActing, userId: granteeId, workspaceId, chatId: generateId() },
          TABLE_DELEGATION_AUDIENCE
        ),
        input: { workspaceId, sortBy: 'name', sortOrder: 'asc', limit: 10 },
      })

    await expect(listTables(true)).resolves.toMatchObject({ tables: [] })
    await expect(listTables(false)).rejects.toMatchObject({
      detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    })
  })

  it('counts grants in a workflow Chat starts only when the person is acting', async () => {
    await grant({ items: ['feature:disableMcpTools'] })
    /** The principal Chat's run_workflow runs a child workflow under. */
    const chatRunPrincipal = (userIsActing: boolean) =>
      createCopilotApplicationPrincipal(
        requireTrustedCopilotExecutionContext({
          copilotToolExecution: true,
          userId: granteeId,
          workspaceId,
          toolCallId: generateId(),
          userIsActing,
        }),
        { audience: 'sim:workflows', ttlMs: 60_000, createDelegationId: () => generateId() }
      )
    /** The run's principal after the queued job carries it to the worker that runs it. */
    const queued = (principal: DelegatedPrincipal): WorkflowExecutionPrincipal => {
      if (principal.serviceId !== 'copilot') throw new Error('Expected a Copilot principal')
      return parsePrincipalFields(structuredClone(serializePrincipalFields(principal)))
    }
    /** In the run, and in a tool call the run makes through the executor's delegation. */
    const assertMcp = async (principal: DelegatedPrincipal) => {
      const run = queued(principal)
      await assertPermissionsAllowed({
        userId: granteeId,
        workspaceId,
        toolKind: 'mcp',
        ctx: runContext(run),
      })
      const executor = createExecutorPrincipal({
        subjectUserId: granteeId,
        workspaceId,
        delegationContext: { kind: 'workflow_execution', workflowId: generateId(), principal: run },
      })
      await assertPermissionsAllowed({
        userId: granteeId,
        workspaceId,
        toolKind: 'mcp',
        grants: principalHoldsGrants(executor, granteeId),
      })
    }

    await expect(assertMcp(chatRunPrincipal(true))).resolves.toBeUndefined()
    await expect(assertMcp(chatRunPrincipal(false))).rejects.toThrow('MCP tools are not allowed')
  })

  it('counts grants in a table cell run only when the write that stamped it was the person acting', async () => {
    await grant({ items: ['feature:disableMcpTools'] })
    const writer = (userIsActing: boolean) =>
      createCopilotChatPrincipal(
        { userIsActing, userId: granteeId, workspaceId, chatId: generateId() },
        'sim:tables'
      )
    /** A workflow column's cell run: the table's system principal, gated on the stamped subject. */
    const assertMcpInCellRun = (userIsActing: boolean) => {
      const context: Partial<ExecutionContext> = {
        principal: { kind: 'system', serviceId: 'table', workspaceId, workflowId: generateId() },
        metadata: { duration: 0, ...capabilityGovernedPrincipalSubject(writer(userIsActing)) },
      }
      return assertPermissionsAllowed({
        userId: adminId,
        workspaceId,
        toolKind: 'mcp',
        ctx: context as ExecutionContext,
      })
    }

    await expect(assertMcpInCellRun(true)).resolves.toBeUndefined()
    await expect(assertMcpInCellRun(false)).rejects.toThrow('MCP tools are not allowed')
  })

  it('approving with the policy outcome changes the group as before', async () => {
    const { request } = await createAccessRequest.execute({
      principal: session(bystanderId),
      input: {
        scope: { kind: 'workspace', workspaceId },
        target: { kind: 'feature', configKey: 'hideFilesTab' },
        reason: 'Need files',
      },
    })
    const preview = await previewAccessRequest.execute({
      principal: admin,
      input: { organizationId, requestId: request.id },
    })
    expect(preview).toMatchObject({ outcome: 'policy', grant: null })

    await resolveAccessRequest.execute({
      principal: admin,
      input: {
        organizationId,
        requestId: request.id,
        decision: { action: 'apply', expectedFingerprint: preview.fingerprint },
      },
    })

    expect(await readDefaultConfig()).toMatchObject({ hideFilesTab: false })
    expect(await listAccessGrants.execute({ principal: admin, input: { organizationId } })).toEqual(
      []
    )
    await db
      .update(permissionGroup)
      .set({ config: DEFAULT_CONFIG })
      .where(eq(permissionGroup.id, defaultGroupId))
  })

  it('takes a departing member off every grant', async () => {
    const created = await grant({
      items: ['feature:hideTablesTab'],
      members: [{ userId: leaverId }],
    })
    await addAccessGrantMembers.execute({
      principal: admin,
      input: {
        organizationId,
        grantId: created.id,
        members: [{ userId: bystanderId, endsAt: null }],
      },
    })
    const [leaver] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.userId, leaverId), eq(member.organizationId, organizationId)))

    const removal = await removeUserFromOrganization({
      organizationId,
      userId: leaverId,
      memberId: leaver.id,
      skipBillingLogic: true,
      onError: 'throw',
    })

    expect(removal.success).toBe(true)
    const remaining = await db
      .select({ userId: accessGrantMember.userId })
      .from(accessGrantMember)
      .where(eq(accessGrantMember.grantId, created.id))
    expect(remaining).toEqual([{ userId: bystanderId }])
  })

  it('keeps the end date of someone added again, and changes it only through the member', async () => {
    const endsAt = inFuture()
    const created = await grant({
      items: ['feature:hideTablesTab'],
      members: [{ userId: granteeId, endsAt }],
    })
    const endOf = async () =>
      (
        await db
          .select({ endsAt: accessGrantMember.endsAt })
          .from(accessGrantMember)
          .where(
            and(eq(accessGrantMember.grantId, created.id), eq(accessGrantMember.userId, granteeId))
          )
      )[0]?.endsAt

    const { added } = await addAccessGrantMembers.execute({
      principal: admin,
      input: {
        organizationId,
        grantId: created.id,
        members: [
          { userId: granteeId, endsAt: null },
          { userId: bystanderId, endsAt: null },
        ],
      },
    })
    expect(added).toEqual([bystanderId])
    expect(await endOf()).toEqual(endsAt)

    await updateAccessGrantMember.execute({
      principal: admin,
      input: { organizationId, grantId: created.id, userId: granteeId, endsAt: null },
    })
    expect(await endOf()).toBeNull()
    await expect(
      updateAccessGrantMember.execute({
        principal: admin,
        input: { organizationId, grantId: created.id, userId: adminId, endsAt: null },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('refuses a grant with no places, or with workspaces and everywhere at once', async () => {
    const base = { organizationId, name: `Grant ${generateId()}`, reason: 'Fixture' }
    await expect(
      createAccessGrant.execute({
        principal: admin,
        input: { ...base, items: ['feature:hideTablesTab'] },
      })
    ).rejects.toMatchObject({ code: 'validation' })
    await expect(
      createAccessGrant.execute({
        principal: admin,
        input: {
          ...base,
          items: ['feature:hideTablesTab'],
          appliesEverywhere: true,
          workspaceIds: [workspaceId],
        },
      })
    ).rejects.toMatchObject({ code: 'validation' })
  })

  it('updates and deletes a grant, which then stops applying', async () => {
    const created = await grant({ items: ['feature:hideTablesTab'] })
    const { grant: updated } = await updateAccessGrant.execute({
      principal: admin,
      input: {
        organizationId,
        grantId: created.id,
        changes: { items: ['feature:hideFilesTab'] },
      },
    })
    expect(updated.items.map((item) => item.key)).toEqual(['feature:hideFilesTab'])
    expect((await workspaceConfig(granteeId))?.hideTablesTab).toBe(true)
    expect((await workspaceConfig(granteeId))?.hideFilesTab).toBe(false)

    await deleteAccessGrant.execute({
      principal: admin,
      input: { organizationId, grantId: created.id },
    })
    expect((await workspaceConfig(granteeId))?.hideFilesTab).toBe(true)
  })

  describe('an OAuth token in a workspace', () => {
    const token = (userId: string): OAuthAccessTokenPrincipal => ({
      kind: 'oauth_access_token',
      userId,
      clientId: 'fixture-client',
      tokenId: `token-${userId}`,
      scopes: ['api:read'],
      expiresAt: inFuture(),
    })
    const call = (userId: string, id = openWorkspaceId) =>
      requireUserCredentialCapabilities(token(userId), {
        workspaceId: id,
        workspaceOrganizationId: organizationId,
        allowPersonalApiKeys: true,
      })

    it('is held to what the owning organization lets its members sign in with', async () => {
      await expect(call(granteeId)).rejects.toMatchObject({
        detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
      })

      await grant({ items: ['feature:disableOAuthAppAccess'] })

      await expect(call(granteeId)).resolves.toBeUndefined()
      await expect(call(bystanderId)).rejects.toMatchObject({
        detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
      })
    })

    it('keeps an outsider on the workspace group alone, and keeps the workspace group for members', async () => {
      await grant({ items: ['feature:disableOAuthAppAccess'], members: [{ userId: granteeId }] })

      await expect(call(outsiderId)).resolves.toBeUndefined()
      await db
        .update(permissionGroup)
        .set({
          config: {
            disableOAuthAppAccess: true,
            deniedAccessRequests: ['feature:disableOAuthAppAccess'],
          },
        })
        .where(eq(permissionGroup.id, openGroupId))
      try {
        await expect(call(granteeId)).rejects.toMatchObject({
          detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
        })
      } finally {
        await db
          .update(permissionGroup)
          .set({ config: {} })
          .where(eq(permissionGroup.id, openGroupId))
      }
    })
  })
})
