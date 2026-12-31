/**
 * The v2 credential list says when a connection stopped working, as the internal list does: an
 * OAuth connection whose refresh was revoked reports `needsReconnect`, and a service account's
 * saved token reports when it `expiresAt`. A working connection carries neither. Renaming a
 * revoked connection still reports it.
 */

import { db } from '@sim/db'
import { account, credential, permissions, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import {
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { updateWorkspaceCredentialUseCase } from '@/lib/credentials/application/crud'
import { listWorkspaceCredentials } from '@/lib/credentials/application/list-workspace-credentials'
import { toV2Credential } from '@/lib/credentials/application/presentation'

const userId = generateId()
const workspaceId = generateId()
const expiresAt = new Date('2027-06-01T00:00:00.000Z')

const credentials = {
  revoked: generateId(),
  working: generateId(),
  expiring: generateId(),
}

async function insertOAuth(credentialId: string, refreshRevokedAt: Date | null) {
  const accountId = generateId()
  const now = new Date()
  await db.insert(account).values({
    id: accountId,
    accountId: `subject-${accountId}`,
    providerId: 'google-email',
    userId,
    refreshRevokedAt,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(credential).values({
    id: credentialId,
    workspaceId,
    type: 'oauth',
    displayName: `Gmail ${credentialId}`,
    providerId: 'google-email',
    accountId,
    createdBy: userId,
  })
}

describe('connection status on the v2 credential list', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Connection status fixture',
      email: `${userId}@connection-status.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Connection status fixture',
      ownerId: userId,
      billedAccountUserId: userId,
    })
    await db.insert(permissions).values({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'admin',
    })
    await insertOAuth(credentials.revoked, now)
    await insertOAuth(credentials.working, null)
    await db.insert(credential).values({
      id: credentials.expiring,
      workspaceId,
      type: 'service_account',
      displayName: 'robot@example.iam.gserviceaccount.com',
      providerId: 'google-service-account',
      accessTokenExpiresAt: expiresAt,
      createdBy: userId,
    })
  }, 60_000)

  afterAll(async () => {
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, userId))
  })

  it.each([
    ['a person', createSessionPrincipal({ userId })],
    ['a workspace API key', createWorkspaceApiKeyPrincipal({ workspaceId })],
  ])('reports it for %s', async (_, principal) => {
    const result = await listWorkspaceCredentials.execute({
      principal,
      input: { workspaceId, sortBy: 'createdAt', sortOrder: 'desc', limit: 50 },
    })
    const listed = Object.fromEntries(
      result.credentials.map((row) => {
        const { needsReconnect, expiresAt: rowExpiresAt } = toV2Credential(row)
        return [row.id, { needsReconnect, expiresAt: rowExpiresAt }]
      })
    )
    expect(listed).toEqual({
      [credentials.revoked]: { needsReconnect: true, expiresAt: undefined },
      [credentials.working]: { needsReconnect: undefined, expiresAt: undefined },
      [credentials.expiring]: { needsReconnect: undefined, expiresAt: expiresAt.toISOString() },
    })
  })

  it('still reports it after a rename', async () => {
    const { credential: renamed, access } = await updateWorkspaceCredentialUseCase.execute({
      principal: createSessionPrincipal({ userId }),
      input: { credentialId: credentials.revoked, displayName: 'Renamed Gmail' },
    })
    const presented = toV2Credential({
      ...renamed,
      hasServiceAccountKey: false,
      role: access.isAdmin ? 'admin' : 'member',
    })
    expect(presented).toMatchObject({ displayName: 'Renamed Gmail', needsReconnect: true })
  })
})
