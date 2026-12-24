/**
 * An OAuth connection whose stored grant lacks scopes Sim's connect flow now requests reports
 * them as `missingScopes` on the internal list and get and the v2 list, for a person and a
 * workspace API key alike. A full grant, an unreported grant, and a non-OAuth credential carry no
 * such field.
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
import { getWorkspaceCredentialUseCase } from '@/lib/credentials/application/crud'
import { listWorkspaceCredentials } from '@/lib/credentials/application/list-workspace-credentials'
import { toV2Credential, toWorkspaceCredential } from '@/lib/credentials/application/presentation'
import { listVisibleWorkspaceCredentials } from '@/lib/credentials/queries'
import { getScopesForService } from '@/lib/oauth/utils'

const userId = generateId()
const workspaceId = generateId()
const gmailScopes = getScopesForService('gmail')
const labelsScope = 'https://www.googleapis.com/auth/gmail.labels'

const credentials = {
  lacking: generateId(),
  full: generateId(),
  unreported: generateId(),
  serviceAccount: generateId(),
}

async function insertOAuth(credentialId: string, scope: string | null) {
  const accountId = generateId()
  const now = new Date()
  await db.insert(account).values({
    id: accountId,
    accountId: `subject-${accountId}`,
    providerId: 'google-email',
    userId,
    scope,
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

describe('missing scopes on credential responses', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Missing scopes fixture',
      email: `${userId}@missing-scopes.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Missing scopes fixture',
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
    await insertOAuth(
      credentials.lacking,
      gmailScopes.filter((scope) => scope !== labelsScope).join(',')
    )
    await insertOAuth(credentials.full, gmailScopes.join(' '))
    await insertOAuth(credentials.unreported, null)
    await db.insert(credential).values({
      id: credentials.serviceAccount,
      workspaceId,
      type: 'service_account',
      displayName: 'robot@example.iam.gserviceaccount.com',
      providerId: 'google-service-account',
      createdBy: userId,
    })
  }, 60_000)

  afterAll(async () => {
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, userId))
  })

  const expected = {
    [credentials.lacking]: [labelsScope],
    [credentials.full]: undefined,
    [credentials.unreported]: undefined,
    [credentials.serviceAccount]: undefined,
  }

  it('reports them on the internal workspace list', async () => {
    const page = await listVisibleWorkspaceCredentials({
      workspaceId,
      userId,
      workspaceAccess: { canAdmin: true },
    })
    const listed = Object.fromEntries(
      page.data.map((row) => [row.id, toWorkspaceCredential(row).missingScopes])
    )
    expect(listed).toEqual(expected)
  })

  it('reports them on the internal get', async () => {
    for (const [credentialId, missingScopes] of Object.entries(expected)) {
      const { credential: row, access } = await getWorkspaceCredentialUseCase.execute({
        principal: createSessionPrincipal({ userId }),
        input: { credentialId },
      })
      expect(toWorkspaceCredential(row, access).missingScopes).toEqual(missingScopes)
    }
  })

  it.each([
    ['a person', createSessionPrincipal({ userId })],
    ['a workspace API key', createWorkspaceApiKeyPrincipal({ workspaceId })],
  ])('reports them on the v2 list for %s', async (_, principal) => {
    const result = await listWorkspaceCredentials.execute({
      principal,
      input: { workspaceId, sortBy: 'createdAt', sortOrder: 'desc', limit: 50 },
    })
    const listed = Object.fromEntries(
      result.credentials.map((row) => [row.id, toV2Credential(row).missingScopes])
    )
    expect(listed).toEqual(expected)
  })
})
