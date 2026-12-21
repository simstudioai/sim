import { db } from '@sim/db'
import {
  account,
  auditLog,
  credential,
  member,
  organization,
  permissionGroup,
  permissionGroupWorkspace,
  permissions,
  user,
  webhook,
  workflow,
  workflowDeploymentVersion,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeRedisConnection } from '@/lib/core/config/redis'
import { handleReconnectCredential } from '@/lib/credentials/draft-hooks'
import { getUserPermissionConfig } from '@/lib/permission-groups/resolve.server'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)

const ownerId = generateId()
const readerId = generateId()
const organizationId = generateId()
const workspaceId = generateId()
const workflowId = generateId()
const undeployedWorkflowId = generateId()
const lockedWorkflowId = generateId()
const versionedWorkflowId = generateId()
const oldVersionId = generateId()
const activeVersionId = generateId()
const groupId = generateId()
const accountId = generateId()
const otherAccountId = generateId()
const credentialId = generateId()
const otherCredentialId = generateId()
const PROVIDER_ID = 'google-email'

const BACKOFF = {
  pollSourceFailures: 4,
  pollBackoffUntil: new Date(Date.now() + 3_600_000).toISOString(),
}

/** A Gmail trigger, on the deployed fixture workflow unless `workflowId` says otherwise. */
async function insertTrigger(values: {
  credentialId?: string
  disabledReason?: string | null
  isActive?: boolean
  archived?: boolean
  workflowId?: string
  deploymentVersionId?: string
}): Promise<string> {
  const id = generateId()
  await db.insert(webhook).values({
    id,
    workflowId: values.workflowId ?? workflowId,
    deploymentVersionId: values.deploymentVersionId ?? null,
    blockId: `trigger-${id}`,
    path: `credential-recovery-${id}`,
    provider: 'gmail',
    isActive: values.isActive ?? false,
    failedCount: 3,
    disabledReason:
      values.disabledReason === undefined ? 'credential_revoked' : values.disabledReason,
    archivedAt: values.archived ? new Date() : null,
    providerConfig: {
      credentialId: values.credentialId ?? credentialId,
      historyId: '4100',
      ...BACKOFF,
    },
  })
  return id
}

async function readTrigger(id: string) {
  const [row] = await db
    .select({
      isActive: webhook.isActive,
      failedCount: webhook.failedCount,
      disabledReason: webhook.disabledReason,
      providerConfig: webhook.providerConfig,
    })
    .from(webhook)
    .where(eq(webhook.id, id))
  return row
}

function reconnect(userId = ownerId) {
  return handleReconnectCredential({
    draft: { credentialId },
    newAccountId: accountId,
    workspaceId,
    userId,
    now: new Date(),
  })
}

async function setWebhookTriggersWithheld(withheld: boolean) {
  await db
    .update(permissionGroup)
    .set({ config: withheld ? { disableWebhookTriggers: true } : {} })
    .where(eq(permissionGroup.id, groupId))
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [ownerId, readerId].map((id) => ({
      id,
      name: 'Trigger recovery fixture',
      email: `${id}@trigger-recovery.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values({
    id: organizationId,
    name: 'Trigger recovery',
    slug: organizationId,
    createdAt: now,
  })
  await db.insert(member).values(
    [ownerId, readerId].map((userId) => ({
      id: generateId(),
      organizationId,
      userId,
      role: 'member',
      createdAt: now,
    }))
  )
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    organizationId,
    ownerId,
    billedAccountUserId: ownerId,
    workspaceMode: 'organization',
    name: 'Trigger recovery',
  })
  await db.insert(permissions).values(
    [
      { userId: ownerId, permissionType: 'write' as const },
      { userId: readerId, permissionType: 'read' as const },
    ].map((row) => ({
      ...row,
      id: generateId(),
      entityType: 'workspace',
      entityId: workspaceId,
    }))
  )
  await db.insert(permissionGroup).values({
    id: groupId,
    organizationId,
    createdBy: ownerId,
    name: 'Trigger recovery fixture',
    config: {},
  })
  await db
    .insert(permissionGroupWorkspace)
    .values({ id: generateId(), permissionGroupId: groupId, workspaceId, organizationId })
  await db.insert(workflow).values(
    [
      { id: workflowId, isDeployed: true, locked: false, name: 'Trigger recovery fixture' },
      {
        id: undeployedWorkflowId,
        isDeployed: false,
        locked: false,
        name: 'Trigger recovery undeployed',
      },
      { id: lockedWorkflowId, isDeployed: true, locked: true, name: 'Trigger recovery locked' },
      {
        id: versionedWorkflowId,
        isDeployed: true,
        locked: false,
        name: 'Trigger recovery versioned',
      },
    ].map((row) => ({
      ...row,
      userId: ownerId,
      workspaceId,
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    }))
  )
  const emptyState = { blocks: {}, edges: [], loops: {}, parallels: {} }
  await db.insert(workflowDeploymentVersion).values([
    {
      id: oldVersionId,
      workflowId: versionedWorkflowId,
      version: 1,
      state: emptyState,
      isActive: false,
    },
    {
      id: activeVersionId,
      workflowId: versionedWorkflowId,
      version: 2,
      state: emptyState,
      isActive: true,
    },
  ])
  await db.insert(account).values(
    [accountId, otherAccountId].map((id) => ({
      id,
      userId: ownerId,
      providerId: PROVIDER_ID,
      accountId: `google-subject-${id}`,
      accessToken: 'access',
      refreshToken: 'refresh',
      scope: 'https://www.googleapis.com/auth/gmail.modify',
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(credential).values(
    [
      { id: credentialId, accountId },
      { id: otherCredentialId, accountId: otherAccountId },
    ].map((row) => ({
      ...row,
      type: 'oauth' as const,
      workspaceId,
      providerId: PROVIDER_ID,
      displayName: `Trigger recovery ${row.id}`,
      createdBy: ownerId,
    }))
  )
})

beforeEach(async () => {
  await setWebhookTriggersWithheld(false)
})

afterAll(async () => {
  await db.delete(credential).where(inArray(credential.id, [credentialId, otherCredentialId]))
  await db.delete(account).where(inArray(account.id, [accountId, otherAccountId]))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  // Reconnects write their audit rows without waiting. Once the workspace is gone none can still
  // land, and until the users go each row still names its actor.
  await db.delete(auditLog).where(inArray(auditLog.actorId, [ownerId, readerId]))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, [ownerId, readerId]))
  await closeRedisConnection()
})

describe('reconnecting an account a polling trigger lost', () => {
  it('turns the trigger back on, clearing its failures, backoff and reason, and audits it', async () => {
    const id = await insertTrigger({})

    await reconnect()

    const row = await readTrigger(id)
    expect(row).toMatchObject({ isActive: true, failedCount: 0, disabledReason: null })
    expect(row.providerConfig).toEqual({ credentialId, historyId: '4100' })
    await expect
      .poll(async () =>
        db
          .select({ action: auditLog.action, actorId: auditLog.actorId })
          .from(auditLog)
          .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.resourceId, id)))
      )
      .toEqual([{ action: 'webhook.updated', actorId: ownerId }])
  })

  it("turns on only the live deployment's trigger of a versioned workflow", async () => {
    const live = await insertTrigger({
      workflowId: versionedWorkflowId,
      deploymentVersionId: activeVersionId,
    })
    const retired = await insertTrigger({
      workflowId: versionedWorkflowId,
      deploymentVersionId: oldVersionId,
    })

    await reconnect()

    expect(await readTrigger(live)).toMatchObject({ isActive: true })
    expect(await readTrigger(retired)).toMatchObject({ isActive: false })
  })

  it('leaves triggers that are off for any other reason, on another account, not live, or locked, off', async () => {
    const failing = await insertTrigger({ disabledReason: 'consecutive_failures' })
    const paused = await insertTrigger({ disabledReason: null })
    const otherAccount = await insertTrigger({ credentialId: otherCredentialId })
    const archived = await insertTrigger({ archived: true })
    const undeployed = await insertTrigger({ workflowId: undeployedWorkflowId })
    const locked = await insertTrigger({ workflowId: lockedWorkflowId })

    await reconnect()

    for (const id of [failing, paused, otherAccount, archived, undeployed, locked]) {
      expect(await readTrigger(id)).toMatchObject({ isActive: false, failedCount: 3 })
    }
  })

  it('leaves the trigger off when the person reconnecting can only read the workspace', async () => {
    const id = await insertTrigger({})

    await reconnect(readerId)

    expect(await readTrigger(id)).toMatchObject({
      isActive: false,
      disabledReason: 'credential_revoked',
    })
  })

  it('turns the trigger back on when the permission group withholds Generic Webhook triggers', async () => {
    const id = await insertTrigger({})
    await setWebhookTriggersWithheld(true)
    expect(await getUserPermissionConfig(ownerId, workspaceId, { grants: true })).toMatchObject({
      disableWebhookTriggers: true,
    })

    await reconnect()

    expect(await readTrigger(id)).toMatchObject({ isActive: true, disabledReason: null })
  })
})
