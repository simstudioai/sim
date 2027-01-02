/**
 * Workspace grants against real Postgres (SIM-2089): access given to a workspace rather than to
 * people, which everyone working there and every automated run there gets.
 */

import type { WorkflowExecutionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  accessGrant,
  accessGrantItem,
  accessGrantMember,
  member,
  organization,
  permissionAccessRequest,
  permissionGroup,
  permissions,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import {
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { getPostgresConstraintName } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isAccessControlEnabled: true }))
vi.mock('@sim/audit', async (original) => ({
  ...(await original<typeof import('@sim/audit')>()),
  recordAudit: vi.fn(),
}))

import {
  type AccessGrantChanges,
  addAccessGrantMembers,
  createAccessGrant,
  type CreateAccessGrantInput,
  deleteAccessGrant,
  listAccessItemHolders,
  readMemberEffectiveAccess,
  updateAccessGrant,
} from '@/lib/access-grants/application/use-cases'
import { removeWorkspacesFromAccessGrants } from '@/lib/access-grants/repository'
import { createAccessRequest } from '@/lib/access-requests/application/requests'
import { previewAccessRequest } from '@/lib/access-requests/application/review'
import { readUserPermissionConfig } from '@/lib/permission-groups/application/read-user-config'
import {
  assertPermissionsAllowed,
  validatePublicApiAllowed,
} from '@/lib/permission-groups/permission-check'
import {
  getUserPermissionConfig,
  getUserPermissionConfigForOrganization,
  resolveUserPermissionConfigsForWorkspaces,
} from '@/lib/permission-groups/resolve.server'
import type { ExecutionContext } from '@/executor/types'

const organizationId = generateId()
const workspaceId = generateId()
const otherWorkspaceId = generateId()
const adminId = generateId()
const memberId = generateId()
const outsiderId = generateId()
const groupId = generateId()
const people = [adminId, memberId, outsiderId]

const SCHEDULE = 'integration:schedule'
const PUBLIC_API = 'feature:disablePublicApi'
const TABLES = 'feature:hideTablesTab'
const SCHEDULE_REFUSAL = /schedule/i
const GROUP_CONFIG = {
  allowedIntegrations: ['agent'],
  hideTablesTab: true,
  hideFilesTab: true,
  disableMcpTools: true,
  disablePublicApi: true,
  deniedAccessRequests: ['feature:hideFilesTab'],
}

const session = (userId: string) => createSessionPrincipal({ userId })
const admin = session(adminId)

function create(input: Partial<CreateAccessGrantInput> & { items: string[] }) {
  return createAccessGrant.execute({
    principal: admin,
    input: { organizationId, name: `Grant ${generateId()}`, reason: 'Fixture', ...input },
  })
}
const workspaceGrant = (items: string[], input: Partial<CreateAccessGrantInput> = {}) =>
  create({ items, audience: 'workspaces', workspaceIds: [workspaceId], ...input })
const peopleGrant = (
  items: string[],
  userId: string,
  where: Partial<CreateAccessGrantInput> = { appliesEverywhere: true }
) => create({ items, members: [{ userId, endsAt: null }], ...where })
const update = (grantId: string, changes: AccessGrantChanges) =>
  updateAccessGrant.execute({ principal: admin, input: { organizationId, grantId, changes } })

/** A run nobody started, billed and attributed to the workspace's billed account. */
function automatedRun(
  principal: WorkflowExecutionPrincipal,
  metadata: Partial<ExecutionContext['metadata']> = {}
): ExecutionContext {
  const context: Partial<ExecutionContext> = {
    workspaceId,
    userId: adminId,
    principal,
    metadata: { duration: 0, ...metadata },
  }
  return context as ExecutionContext
}
const system = (
  serviceId: 'schedule' | 'table' | 'internal' | 'public_api'
): WorkflowExecutionPrincipal => ({
  kind: 'system',
  serviceId,
  workspaceId,
  workflowId: generateId(),
})
const scheduleRun = () => automatedRun(system('schedule'))
const runBlock = (ctx: ExecutionContext, blockType: string, inWorkspace = workspaceId) =>
  assertPermissionsAllowed({ userId: ctx.userId, workspaceId: inWorkspace, blockType, ctx })

describe('workspace grants', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      people.map((id) => ({
        id,
        name: `Workspace grant fixture ${id.slice(0, 4)}`,
        email: `${id}@workspace-grants.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(organization).values({
      id: organizationId,
      name: 'Workspace grants fixture',
      slug: organizationId,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(member).values(
      [adminId, memberId].map((userId) => ({
        id: generateId(),
        userId,
        organizationId,
        role: userId === adminId ? 'owner' : 'member',
        createdAt: now,
      }))
    )
    await insertWorkspaceFixture(
      db,
      [workspaceId, otherWorkspaceId].map((id) => ({
        id,
        name: 'Workspace grants fixture',
        ownerId: adminId,
        billedAccountUserId: adminId,
        organizationId,
        workspaceMode: 'organization' as const,
      }))
    )
    await db.insert(permissions).values(
      [memberId, outsiderId].flatMap((userId) =>
        [workspaceId, otherWorkspaceId].map((entityId) => ({
          id: generateId(),
          userId,
          entityType: 'workspace',
          entityId,
          permissionType: 'write' as const,
        }))
      )
    )
    await db.insert(permissionGroup).values({
      id: groupId,
      organizationId,
      name: 'Basic',
      createdBy: adminId,
      isDefault: true,
      config: GROUP_CONFIG,
    })
  })

  afterEach(async () => {
    await db
      .delete(permissionAccessRequest)
      .where(eq(permissionAccessRequest.organizationId, organizationId))
    await db.delete(accessGrant).where(eq(accessGrant.organizationId, organizationId))
  })

  afterAll(async () => {
    await deleteWorkspaceFixture(db, inArray(workspace.id, [workspaceId, otherWorkspaceId]))
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(inArray(user.id, people))
  })

  it('lets a scheduled run use its item until the grant ends or is deleted', async () => {
    await expect(runBlock(scheduleRun(), 'schedule')).rejects.toThrow(SCHEDULE_REFUSAL)
    const grant = await workspaceGrant([SCHEDULE])
    await expect(runBlock(scheduleRun(), 'schedule')).resolves.toBeUndefined()

    await update(grant.id, { endsAt: new Date(Date.now() - 60_000) })
    await expect(runBlock(scheduleRun(), 'schedule')).rejects.toThrow(SCHEDULE_REFUSAL)
    await update(grant.id, { endsAt: null })
    await expect(runBlock(scheduleRun(), 'schedule')).resolves.toBeUndefined()

    await deleteAccessGrant.execute({
      principal: admin,
      input: { organizationId, grantId: grant.id },
    })
    await expect(runBlock(scheduleRun(), 'schedule')).rejects.toThrow(SCHEDULE_REFUSAL)
  })

  it('reaches every kind of automated run, none of which gets the billed account’s own grant', async () => {
    const workflowId = generateId()
    const runs: Record<string, ExecutionContext> = {
      schedule: scheduleRun(),
      webhook: automatedRun({
        kind: 'system',
        serviceId: 'webhook',
        webhookId: generateId(),
        workspaceId,
        workflowId,
        provider: 'generic',
      }),
      publicApi: automatedRun(system('public_api')),
      internal: automatedRun(system('internal')),
      publicChat: automatedRun({
        kind: 'system',
        serviceId: 'chat',
        workspaceId,
        workflowId,
      }),
      workspaceApiKey: automatedRun(createWorkspaceApiKeyPrincipal({ workspaceId })),
      tableCellWithoutPerson: automatedRun(system('table'), { capabilityGovernedUserId: null }),
      tableCellForBilledAccount: automatedRun(system('table'), {
        capabilityGovernedUserId: adminId,
        capabilityGovernedHoldsGrants: false,
      }),
    }
    const mcpIn = (ctx: ExecutionContext) =>
      assertPermissionsAllowed({ userId: ctx.userId, workspaceId, toolKind: 'mcp', ctx }).then(
        () => 'allowed',
        (error: Error) => error.message
      )
    const outcomes = async () =>
      Object.fromEntries(
        await Promise.all(
          Object.entries(runs).map(async ([kind, ctx]) => [kind, await mcpIn(ctx)] as const)
        )
      )
    const every = (outcome: unknown) =>
      Object.fromEntries(Object.keys(runs).map((kind) => [kind, outcome]))

    /** Limited to the runs' own workspace, so only the audience keeps it from them. */
    await peopleGrant(['feature:disableMcpTools'], adminId, { workspaceIds: [workspaceId] })
    await peopleGrant(['feature:disableMcpTools'], adminId)
    expect(await outcomes()).toEqual(every(expect.stringContaining('MCP tools are not allowed')))
    await workspaceGrant(['feature:disableMcpTools'])
    expect(await outcomes()).toEqual(every('allowed'))
  })

  it('admits an anonymous public API call', async () => {
    const call = () => validatePublicApiAllowed(adminId, workspaceId, { grants: false })
    await expect(call()).rejects.toThrow('Public API access is not allowed')
    await workspaceGrant([PUBLIC_API])
    await expect(call()).resolves.toBeUndefined()
  })

  it('applies to everyone in its workspace, people outside the organization included, and nowhere else', async () => {
    await workspaceGrant([TABLES])
    const hidden = async (userId: string | null, id: string) =>
      (await getUserPermissionConfig(userId, id, { grants: userId !== null }))?.hideTablesTab

    for (const userId of [memberId, outsiderId, null]) {
      expect(await hidden(userId, workspaceId)).toBe(false)
      expect(await hidden(userId, otherWorkspaceId)).toBe(true)
    }
    expect(
      (await getUserPermissionConfigForOrganization(organizationId, memberId))?.hideTablesTab
    ).toBe(true)
    const configs = await resolveUserPermissionConfigsForWorkspaces(
      memberId,
      organizationId,
      [workspaceId, otherWorkspaceId],
      { grants: false }
    )
    expect(configs.get(workspaceId)?.hideTablesTab).toBe(false)
    expect(configs.get(otherWorkspaceId)?.hideTablesTab).toBe(true)
    const viewed = await readUserPermissionConfig.execute({
      principal: session(outsiderId),
      input: { workspaceId },
    })
    expect(viewed.config?.hideTablesTab).toBe(false)
  })

  it('shows a trigger as withheld to someone holding only their own grant of it', async () => {
    const grant = await peopleGrant([TABLES], memberId)
    /** As stored before workspace grants existed. */
    await db
      .insert(accessGrantItem)
      .values({ id: generateId(), grantId: grant.id, targetKey: SCHEDULE })
    const viewed = async () =>
      (
        await readUserPermissionConfig.execute({
          principal: session(memberId),
          input: { workspaceId },
        })
      ).config
    expect(await viewed()).toMatchObject({
      hideTablesTab: false,
      allowedIntegrations: expect.not.arrayContaining(['schedule']),
    })
    await workspaceGrant([SCHEDULE])
    expect((await viewed())?.allowedIntegrations).toContain('schedule')
  })

  it('never lifts an item withheld from requests', async () => {
    await workspaceGrant(['feature:hideFilesTab'])
    expect(
      (await getUserPermissionConfig(memberId, workspaceId, { grants: true }))?.hideFilesTab
    ).toBe(true)
  })

  it('keeps a person’s access when either of their two grants goes', async () => {
    const forWorkspace = await workspaceGrant([TABLES])
    const forPerson = await peopleGrant([TABLES], memberId)
    const hidden = async () =>
      (await getUserPermissionConfig(memberId, workspaceId, { grants: true }))?.hideTablesTab
    const end = (grantId: string, endsAt: Date | null) => update(grantId, { endsAt })
    const past = new Date(Date.now() - 60_000)

    await end(forPerson.id, past)
    expect(await hidden()).toBe(false)
    await end(forPerson.id, null)
    await end(forWorkspace.id, past)
    expect(await hidden()).toBe(false)
    await end(forPerson.id, past)
    expect(await hidden()).toBe(true)
  })

  it('refuses people, a directory group, everywhere, and items that only work outside a workspace', async () => {
    const invalid = { code: 'validation' }
    await expect(
      workspaceGrant([TABLES], { members: [{ userId: memberId, endsAt: null }] })
    ).rejects.toMatchObject(invalid)
    await expect(
      workspaceGrant([TABLES], { directoryGroupId: generateId() })
    ).rejects.toMatchObject({ ...invalid, message: expect.stringContaining('workspace grant') })
    await expect(
      create({ items: [TABLES], audience: 'workspaces', appliesEverywhere: true })
    ).rejects.toMatchObject(invalid)
    await expect(workspaceGrant(['api:search'])).rejects.toMatchObject(invalid)

    const grant = await workspaceGrant([TABLES])
    await expect(update(grant.id, { appliesEverywhere: true })).rejects.toMatchObject(invalid)
    await expect(update(grant.id, { directoryGroupId: generateId() })).rejects.toMatchObject({
      ...invalid,
      message: expect.stringContaining('workspace grant'),
    })
    await expect(
      addAccessGrantMembers.execute({
        principal: admin,
        input: {
          organizationId,
          grantId: grant.id,
          members: [{ userId: memberId, endsAt: null }],
        },
      })
    ).rejects.toMatchObject(invalid)
    expect(
      await db.select().from(accessGrantMember).where(eq(accessGrantMember.grantId, grant.id))
    ).toEqual([])
  })

  it('gives items only automated runs use to workspaces, never to people', async () => {
    for (const item of [SCHEDULE, 'integration:generic_webhook', PUBLIC_API])
      await expect(peopleGrant([item], memberId)).rejects.toMatchObject({
        code: 'validation',
        message: expect.stringContaining('workspace grant'),
      })
    const people = await peopleGrant([TABLES], memberId)
    await expect(update(people.id, { items: [TABLES, SCHEDULE] })).rejects.toMatchObject({
      code: 'validation',
    })
  })

  it('lets a people grant that already holds such an item keep it through later edits', async () => {
    const grant = await peopleGrant([TABLES], memberId)
    /** As stored before workspace grants existed. */
    await db
      .insert(accessGrantItem)
      .values({ id: generateId(), grantId: grant.id, targetKey: SCHEDULE })
    const { grant: updated } = await update(grant.id, {
      items: [TABLES, SCHEDULE, 'feature:disableMcpTools'],
      workspaceIds: [workspaceId],
    })
    expect(updated.items.map((item) => item.key)).toContain(SCHEDULE)
  })

  it('counts a request as already met once an administrator gave the workspace the item', async () => {
    const { request } = await createAccessRequest.execute({
      principal: session(memberId),
      input: {
        scope: { kind: 'workspace', workspaceId },
        target: { kind: 'integration', id: 'schedule' },
        reason: 'Need schedules',
      },
    })
    await workspaceGrant([SCHEDULE])
    const preview = await previewAccessRequest.execute({
      principal: admin,
      input: { requestId: request.id, organizationId, outcome: 'workspace_grant' },
    })
    expect(preview).toMatchObject({
      canApply: true,
      alreadyAvailable: true,
      changes: [],
    })
  })

  it('applies nowhere once its last workspace is gone', async () => {
    await workspaceGrant([SCHEDULE])
    await db.transaction((tx) =>
      removeWorkspacesFromAccessGrants(tx, organizationId, [workspaceId])
    )
    await expect(runBlock(scheduleRun(), 'schedule')).rejects.toThrow(SCHEDULE_REFUSAL)
    await expect(runBlock(scheduleRun(), 'schedule', otherWorkspaceId)).rejects.toThrow(
      SCHEDULE_REFUSAL
    )
  })

  it('is named by Check access and by People with access', async () => {
    const grant = await workspaceGrant([TABLES])
    const access = await readMemberEffectiveAccess.execute({
      principal: admin,
      input: { organizationId, userId: memberId, workspaceId },
    })
    expect(access.settings.find((setting) => setting.key === 'hideTablesTab')).toMatchObject({
      value: false,
      source: 'grant',
      grants: [{ grantId: grant.id }],
    })
    expect(access.grants).toMatchObject([{ grantId: grant.id, audience: 'workspaces' }])

    const holdersAt = async (id?: string) =>
      (
        await listAccessItemHolders.execute({
          principal: admin,
          input: { organizationId, item: TABLES, ...(id ? { workspaceId: id } : {}) },
        })
      ).grants
    expect(await holdersAt(workspaceId)).toMatchObject([
      { grantId: grant.id, audience: 'workspaces', workspaceIds: [workspaceId], members: [] },
    ])
    expect(await holdersAt(otherWorkspaceId)).toEqual([])
    expect(await holdersAt()).toEqual([])
  })

  it('is refused by the database when it applies everywhere or belongs to one person', async () => {
    const insert = (values: { appliesEverywhere: boolean; personalUserId?: string }) =>
      db
        .insert(accessGrant)
        .values({
          id: generateId(),
          organizationId,
          name: generateId(),
          reason: 'Fixture',
          audience: 'workspaces',
          ...values,
        })
        .then(
          () => null,
          (error: unknown) => getPostgresConstraintName(error)
        )
    const refused = 'access_grant_workspaces_audience_check'
    expect(await insert({ appliesEverywhere: true })).toBe(refused)
    expect(await insert({ appliesEverywhere: false, personalUserId: memberId })).toBe(refused)
  })
})
