/**
 * Creating a workspace secret with its value, against real PostgreSQL: the value and its
 * `env_workspace` credential are written together or not at all, and a name another secret holds,
 * with or without a credential, is refused without touching its value.
 */
import { db } from '@sim/db'
import {
  credential,
  credentialMember,
  permissions,
  user,
  workspace,
  workspaceEnvironment,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/posthog/server', () => posthogServerMock)

import { decryptSecret, encryptSecret } from '@/lib/core/security/encryption'
import { createWorkspaceCredential } from '@/lib/credentials/application/crud'

const adminId = generateId()
const writerId = generateId()
const workspaceId = generateId()
const admin = createSessionPrincipal({ userId: adminId, sessionId: generateId() })
const writer = createSessionPrincipal({ userId: writerId, sessionId: generateId() })

function create(principal: typeof admin, envKey: string, value: string) {
  return createWorkspaceCredential.execute({
    principal,
    input: { workspaceId, type: 'env_workspace', envKey, value, description: 'Billing API' },
  })
}

async function storedValue(name: string): Promise<string | undefined> {
  const [row] = await db
    .select({ variables: workspaceEnvironment.variables })
    .from(workspaceEnvironment)
    .where(eq(workspaceEnvironment.workspaceId, workspaceId))
  const encrypted = (row?.variables as Record<string, string> | undefined)?.[name]
  return encrypted === undefined ? undefined : (await decryptSecret(encrypted)).decrypted
}

function credentialsNamed(name: string) {
  return db
    .select({ id: credential.id, description: credential.description })
    .from(credential)
    .where(and(eq(credential.workspaceId, workspaceId), eq(credential.envKey, name)))
}

describe('creating a workspace secret with its value', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      [adminId, writerId].map((id) => ({
        id,
        name: 'Secret create fixture',
        email: `${id}@secret-create.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Secret create fixture',
      ownerId: adminId,
      billedAccountUserId: adminId,
    })
    await db.insert(permissions).values(
      [
        { userId: adminId, permissionType: 'admin' as const },
        { userId: writerId, permissionType: 'write' as const },
      ].map((grant) => ({
        id: generateId(),
        entityType: 'workspace',
        entityId: workspaceId,
        ...grant,
      }))
    )
  })

  beforeEach(async () => {
    await db.delete(credential).where(eq(credential.workspaceId, workspaceId))
    await db.delete(workspaceEnvironment).where(eq(workspaceEnvironment.workspaceId, workspaceId))
  })

  afterAll(async () => {
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(inArray(user.id, [adminId, writerId]))
  })

  it('stores the value and its credential, with the writer as its admin', async () => {
    const result = await create(writer, 'BILLING_KEY', 'sk-first')

    expect(result).toMatchObject({ created: true, credential: { envKey: 'BILLING_KEY' } })
    expect(await storedValue('BILLING_KEY')).toBe('sk-first')
    expect(await credentialsNamed('BILLING_KEY')).toEqual([
      { id: result.credential.id, description: 'Billing API' },
    ])
    const admins = await db
      .select({ userId: credentialMember.userId })
      .from(credentialMember)
      .where(
        and(
          eq(credentialMember.credentialId, result.credential.id),
          eq(credentialMember.role, 'admin')
        )
      )
    expect(admins).toEqual([{ userId: writerId }])
  })

  it('refuses a name another secret holds and keeps its value', async () => {
    const first = await create(writer, 'BILLING_KEY', 'sk-first')

    await expect(create(admin, 'BILLING_KEY', 'sk-second')).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(await storedValue('BILLING_KEY')).toBe('sk-first')
    expect(await credentialsNamed('BILLING_KEY')).toEqual([
      { id: first.credential.id, description: 'Billing API' },
    ])
  })

  it('refuses a name with a stored value and no credential, writing neither', async () => {
    const variables = { LEGACY_KEY: (await encryptSecret('original')).encrypted }
    await db.insert(workspaceEnvironment).values({ id: generateId(), workspaceId, variables })

    await expect(create(admin, 'LEGACY_KEY', 'replaced')).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(await storedValue('LEGACY_KEY')).toBe('original')
    expect(await credentialsNamed('LEGACY_KEY')).toEqual([])
  })
})
