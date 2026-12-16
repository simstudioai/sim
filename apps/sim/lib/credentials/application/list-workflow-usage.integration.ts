import { db } from '@sim/db'
import {
  account,
  credential,
  credentialMember,
  permissions,
  user,
  workflow,
  workflowDeploymentVersion,
  workflowSchedule,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CREDENTIAL_WORKFLOW_USAGE_LIMIT } from '@/lib/api/contracts/credentials'
import { listCredentialWorkflowUsageUseCase } from '@/lib/credentials/application/list-workflow-usage'

const credentialAdminId = generateId()
const credentialMemberId = generateId()
const workspaceAdminId = generateId()
const outsiderId = generateId()
const userIds = [credentialAdminId, credentialMemberId, workspaceAdminId, outsiderId]

const workspaceId = generateId()
const otherWorkspaceId = generateId()
const accountId = generateId()
const credentialId = generateId()

const scheduledWorkflowId = generateId()
const usedTwiceWorkflowId = generateId()
const oldVersionOnlyWorkflowId = generateId()
const archivedWorkflowId = generateId()
const undeployedWorkflowId = generateId()
const otherCredentialWorkflowId = generateId()
const foreignWorkflowId = generateId()
const extraWorkflowIds = [generateId(), generateId()]
const legacyAccountWorkflowId = generateId()
const twinActiveWorkflowId = generateId()

const emptyState = { blocks: {}, edges: [], loops: {}, parallels: {} }

function stateUsing(id: string, blockIds = ['gmail']) {
  return {
    ...emptyState,
    blocks: Object.fromEntries(
      blockIds.map((blockId) => [
        blockId,
        {
          id: blockId,
          type: 'gmail',
          subBlocks: { credential: { id: 'credential', type: 'oauth-input', value: id } },
        },
      ])
    ),
  }
}

function listUsage(
  userId: string,
  { limit = CREDENTIAL_WORKFLOW_USAGE_LIMIT, assertedWorkspaceId = workspaceId } = {}
) {
  return listCredentialWorkflowUsageUseCase.execute({
    principal: createSessionPrincipal({ userId }),
    input: { credentialId, workspaceId: assertedWorkspaceId, limit },
  })
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    userIds.map((id) => ({
      id,
      name: id,
      email: `${id}@credential-usage.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await insertWorkspaceFixture(db, [
    {
      id: workspaceId,
      name: 'Credential usage',
      ownerId: credentialAdminId,
      billedAccountUserId: credentialAdminId,
    },
    {
      id: otherWorkspaceId,
      name: 'Credential usage elsewhere',
      ownerId: credentialAdminId,
      billedAccountUserId: credentialAdminId,
    },
  ])
  await db.insert(permissions).values(
    [
      { userId: credentialAdminId, permissionType: 'write' as const },
      { userId: credentialMemberId, permissionType: 'write' as const },
      { userId: workspaceAdminId, permissionType: 'admin' as const },
    ].map((row) => ({
      ...row,
      id: generateId(),
      entityType: 'workspace' as const,
      entityId: workspaceId,
    }))
  )
  await db.insert(account).values({
    id: accountId,
    accountId: 'sender@example.com',
    providerId: 'google-email',
    userId: credentialAdminId,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(credential).values({
    id: credentialId,
    workspaceId,
    type: 'oauth',
    displayName: 'sender@example.com',
    providerId: 'google-email',
    accountId,
    createdBy: credentialAdminId,
  })
  await db.insert(credentialMember).values([
    {
      id: generateId(),
      credentialId,
      userId: credentialAdminId,
      role: 'admin' as const,
      status: 'active' as const,
    },
    {
      id: generateId(),
      credentialId,
      userId: credentialMemberId,
      role: 'member' as const,
      status: 'active' as const,
    },
  ])

  const workflows: Array<{
    id: string
    name: string
    workspaceId?: string
    isDeployed?: boolean
    archivedAt?: Date
  }> = [
    { id: scheduledWorkflowId, name: 'Weekly digest' },
    { id: usedTwiceWorkflowId, name: 'Follow-ups' },
    { id: oldVersionOnlyWorkflowId, name: 'Moved to another account' },
    { id: archivedWorkflowId, name: 'Archived sender', archivedAt: now },
    { id: undeployedWorkflowId, name: 'Never deployed', isDeployed: false },
    { id: otherCredentialWorkflowId, name: 'Other account' },
    { id: foreignWorkflowId, name: 'Elsewhere', workspaceId: otherWorkspaceId },
    { id: extraWorkflowIds[0], name: 'Extra A' },
    { id: extraWorkflowIds[1], name: 'Extra B' },
    { id: legacyAccountWorkflowId, name: 'Legacy account' },
    { id: twinActiveWorkflowId, name: 'Twin actives' },
  ]
  await db.insert(workflow).values(
    workflows.map((row) => ({
      id: row.id,
      name: row.name,
      userId: credentialAdminId,
      workspaceId: row.workspaceId ?? workspaceId,
      isDeployed: row.isDeployed ?? true,
      archivedAt: row.archivedAt ?? null,
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    }))
  )

  const scheduledLiveVersionId = generateId()
  const usedTwiceOldVersionId = generateId()
  const extraVersionIds = extraWorkflowIds.map(() => generateId())
  const newerTwinVersionId = generateId()
  const versions: Array<{
    id?: string
    workflowId: string
    version?: number
    isActive: boolean
    state: unknown
    createdAt?: Date
  }> = [
    {
      id: scheduledLiveVersionId,
      workflowId: scheduledWorkflowId,
      isActive: true,
      state: stateUsing(credentialId),
    },
    {
      id: usedTwiceOldVersionId,
      workflowId: usedTwiceWorkflowId,
      version: 1,
      isActive: false,
      state: stateUsing(credentialId),
    },
    {
      workflowId: usedTwiceWorkflowId,
      version: 2,
      isActive: true,
      state: stateUsing(credentialId, ['first', 'second']),
    },
    {
      workflowId: oldVersionOnlyWorkflowId,
      version: 1,
      isActive: false,
      state: stateUsing(credentialId),
    },
    { workflowId: oldVersionOnlyWorkflowId, version: 2, isActive: true, state: emptyState },
    { workflowId: archivedWorkflowId, isActive: true, state: stateUsing(credentialId) },
    { workflowId: undeployedWorkflowId, isActive: true, state: stateUsing(credentialId) },
    {
      workflowId: otherCredentialWorkflowId,
      isActive: true,
      state: stateUsing(generateId()),
    },
    { workflowId: foreignWorkflowId, isActive: true, state: stateUsing(credentialId) },
    ...extraWorkflowIds.map((workflowId, index) => ({
      id: extraVersionIds[index],
      workflowId,
      isActive: true,
      state: stateUsing(credentialId),
    })),
    { workflowId: legacyAccountWorkflowId, isActive: true, state: stateUsing(accountId) },
    {
      workflowId: twinActiveWorkflowId,
      version: 1,
      isActive: true,
      state: stateUsing(credentialId),
      createdAt: new Date(now.getTime() - 60_000),
    },
    {
      id: newerTwinVersionId,
      workflowId: twinActiveWorkflowId,
      version: 2,
      isActive: true,
      state: stateUsing(credentialId),
      createdAt: now,
    },
  ]
  await db
    .insert(workflowDeploymentVersion)
    .values(
      versions.map((row) => ({ ...row, id: row.id ?? generateId(), version: row.version ?? 1 }))
    )

  const schedule = (
    workflowId: string,
    deploymentVersionId: string,
    status: string,
    archivedAt: Date | null = null
  ) => ({
    id: generateId(),
    workflowId,
    deploymentVersionId,
    blockId: 'schedule',
    triggerType: 'schedule',
    cronExpression: '0 9 * * 1',
    timezone: 'UTC',
    status,
    archivedAt,
    createdAt: now,
    updatedAt: now,
  })
  await db
    .insert(workflowSchedule)
    .values([
      schedule(scheduledWorkflowId, scheduledLiveVersionId, 'active'),
      schedule(usedTwiceWorkflowId, usedTwiceOldVersionId, 'active'),
      schedule(extraWorkflowIds[0], extraVersionIds[0], 'disabled'),
      schedule(extraWorkflowIds[1], extraVersionIds[1], 'active', now),
      schedule(twinActiveWorkflowId, newerTwinVersionId, 'active'),
    ])
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, inArray(workspace.id, [workspaceId, otherWorkspaceId]))
  await db.delete(user).where(inArray(user.id, userIds))
})

describe('listCredentialWorkflowUsageUseCase', () => {
  it('lists each deployed workflow whose live version uses the credential, scheduled first', async () => {
    const usage = await listUsage(credentialAdminId)
    expect(usage.total).toBe(6)
    expect(usage.workflows).toEqual([
      { workflowId: twinActiveWorkflowId, workflowName: 'Twin actives', hasActiveSchedule: true },
      { workflowId: scheduledWorkflowId, workflowName: 'Weekly digest', hasActiveSchedule: true },
      { workflowId: extraWorkflowIds[0], workflowName: 'Extra A', hasActiveSchedule: false },
      { workflowId: extraWorkflowIds[1], workflowName: 'Extra B', hasActiveSchedule: false },
      { workflowId: usedTwiceWorkflowId, workflowName: 'Follow-ups', hasActiveSchedule: false },
      {
        workflowId: legacyAccountWorkflowId,
        workflowName: 'Legacy account',
        hasActiveSchedule: false,
      },
    ])
  })

  it('lists a workflow whose live version still holds the legacy account id', async () => {
    const usage = await listUsage(credentialAdminId)
    expect(usage.workflows.map((row) => row.workflowId)).toContain(legacyAccountWorkflowId)
  })

  it('counts a workflow with two active versions once, by its newest version', async () => {
    const usage = await listUsage(credentialAdminId)
    expect(usage.workflows.filter((row) => row.workflowId === twinActiveWorkflowId)).toEqual([
      { workflowId: twinActiveWorkflowId, workflowName: 'Twin actives', hasActiveSchedule: true },
    ])
    expect(usage.total).toBe(6)
  })

  it('caps the list but still counts every workflow', async () => {
    const usage = await listUsage(credentialAdminId, { limit: 2 })
    expect(usage.workflows.map((row) => row.workflowId)).toEqual([
      twinActiveWorkflowId,
      scheduledWorkflowId,
    ])
    expect(usage.total).toBe(6)
  })

  it('answers a workspace admin who is not a member of the credential', async () => {
    expect((await listUsage(workspaceAdminId)).total).toBe(6)
  })

  it('refuses a credential member who is not its admin', async () => {
    await expect(listUsage(credentialMemberId)).rejects.toMatchObject({
      detailCode: 'CREDENTIAL_ADMIN_ACCESS_REQUIRED',
    })
  })

  it('refuses a caller without access to the workspace', async () => {
    await expect(listUsage(outsiderId)).rejects.toMatchObject({ name: 'NoWorkspaceAccessError' })
  })

  it('conceals the credential when another workspace is asserted', async () => {
    await expect(
      listUsage(credentialAdminId, { assertedWorkspaceId: otherWorkspaceId })
    ).rejects.toMatchObject({
      code: 'not_found',
    })
  })
})
