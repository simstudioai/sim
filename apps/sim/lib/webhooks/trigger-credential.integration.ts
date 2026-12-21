/**
 * Which saved credentials a trigger may deploy with, against real PostgreSQL. Webhook handlers
 * later use the resolved credential by ID alone, so a credential from another workspace, provider,
 * or kind must never resolve here.
 */
import { db } from '@sim/db'
import { account, credential, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolveTriggerCredentialId } from '@/lib/webhooks/deploy'

const owner = `trigger-credential-owner-${generateId()}`
const workspaceId = generateId()
const otherWorkspaceId = generateId()
const credentials = {
  monaco: generateId(),
  otherWorkspaceMonaco: generateId(),
  granola: generateId(),
  gmailServiceAccount: generateId(),
  bamboohrOAuth: generateId(),
  bamboohrApiKey: generateId(),
  otherWorkspaceBamboohrApiKey: generateId(),
  freshservice: generateId(),
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: owner,
    name: 'Trigger Credential',
    email: `${owner}@trigger-credential.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  for (const id of [workspaceId, otherWorkspaceId]) {
    await insertWorkspaceFixture(db, {
      id,
      name: 'Trigger Credential',
      ownerId: owner,
      billedAccountUserId: owner,
    })
  }
  const serviceAccount = (id: string, providerId: string, scope = workspaceId) => ({
    id,
    workspaceId: scope,
    type: 'service_account' as const,
    displayName: providerId,
    providerId,
    createdBy: owner,
  })
  const bamboohrAccountId = generateId()
  await db.insert(account).values({
    id: bamboohrAccountId,
    accountId: 'bamboohr:v1:acme:connection',
    providerId: 'bamboohr',
    userId: owner,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(credential).values([
    serviceAccount(credentials.monaco, 'monaco-service-account'),
    serviceAccount(credentials.otherWorkspaceMonaco, 'monaco-service-account', otherWorkspaceId),
    serviceAccount(credentials.granola, 'granola-service-account'),
    serviceAccount(credentials.gmailServiceAccount, 'google-email'),
    serviceAccount(credentials.bamboohrApiKey, 'bamboohr-service-account'),
    serviceAccount(
      credentials.otherWorkspaceBamboohrApiKey,
      'bamboohr-service-account',
      otherWorkspaceId
    ),
    serviceAccount(credentials.freshservice, 'freshservice-service-account'),
    {
      id: credentials.bamboohrOAuth,
      workspaceId,
      type: 'oauth' as const,
      displayName: 'bamboohr',
      providerId: 'bamboohr',
      accountId: bamboohrAccountId,
      createdBy: owner,
    },
  ])
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, inArray(workspace.id, [workspaceId, otherWorkspaceId]))
  await db.delete(user).where(eq(user.id, owner))
})

describe('resolveTriggerCredentialId', () => {
  it('resolves a service account of the same workspace and service', async () => {
    expect(
      await resolveTriggerCredentialId(credentials.monaco, workspaceId, 'monaco', 'service-account')
    ).toBe(credentials.monaco)
  })

  it.each([
    ["another workspace's credential", credentials.otherWorkspaceMonaco],
    ["another provider's credential", credentials.granola],
  ])('refuses %s for a service-account trigger', async (_case, credentialId) => {
    expect(
      await resolveTriggerCredentialId(credentialId, workspaceId, 'monaco', 'service-account')
    ).toBeNull()
  })

  it('refuses a service account for an OAuth trigger', async () => {
    expect(
      await resolveTriggerCredentialId(credentials.gmailServiceAccount, workspaceId, 'gmail')
    ).toBeNull()
  })

  it.each([
    ['an OAuth account', credentials.bamboohrOAuth],
    ['a service account', credentials.bamboohrApiKey],
  ])('resolves %s of the service for a trigger that takes either kind', async (_case, id) => {
    expect(await resolveTriggerCredentialId(id, workspaceId, 'bamboohr', 'any')).toBe(id)
  })

  it.each([
    ["another workspace's service account", credentials.otherWorkspaceBamboohrApiKey],
    ["another provider's service account", credentials.freshservice],
  ])('refuses %s for a trigger that takes either kind', async (_case, id) => {
    expect(await resolveTriggerCredentialId(id, workspaceId, 'bamboohr', 'any')).toBeNull()
  })
})
