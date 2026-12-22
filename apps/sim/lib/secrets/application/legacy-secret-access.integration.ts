/**
 * Workspace secrets stored before the credential ACL have a value and no `env_workspace` credential
 * row. Against real PostgreSQL: only a workspace admin may set, delete or claim one, through every
 * surface that writes secrets, while a writer still adds new ones.
 */
import { db } from '@sim/db'
import {
  auditLog,
  credential,
  credentialMember,
  permissions,
  user,
  workspace,
  workspaceEnvironment,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { createRouteContext } from '@sim/testing/helpers/http'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/posthog/server', () => posthogServerMock)
vi.mock('@/lib/auth', () => authMock)

import { decryptSecret, encryptSecret } from '@/lib/core/security/encryption'
import { createWorkspaceCredential } from '@/lib/credentials/application/crud'
import { deleteWorkspaceSecrets } from '@/lib/credentials/secret-values'
import { deleteSecretUseCase, setSecretUseCase } from '@/lib/secrets/application/use-cases'
import { DELETE, PUT } from '@/app/api/workspaces/[id]/environment/route'

const LEGACY = 'LEGACY_KEY'
const ORIGINAL = 'original-value'

const adminId = generateId()
const writerId = generateId()
const workspaceId = generateId()
const admin = createSessionPrincipal({ userId: adminId, sessionId: generateId() })
const writer = createSessionPrincipal({ userId: writerId, sessionId: generateId() })

async function storedValue(name: string): Promise<string | undefined> {
  const [row] = await db
    .select({ variables: workspaceEnvironment.variables })
    .from(workspaceEnvironment)
    .where(eq(workspaceEnvironment.workspaceId, workspaceId))
  const encrypted = (row?.variables as Record<string, string> | undefined)?.[name]
  return encrypted === undefined ? undefined : (await decryptSecret(encrypted)).decrypted
}

async function credentialAdmins(name: string): Promise<string[]> {
  const rows = await db
    .select({ userId: credentialMember.userId })
    .from(credentialMember)
    .innerJoin(credential, eq(credential.id, credentialMember.credentialId))
    .where(
      and(
        eq(credential.workspaceId, workspaceId),
        eq(credential.envKey, name),
        eq(credentialMember.role, 'admin')
      )
    )
  return rows.map((row) => row.userId)
}

const environmentHandlers = { PUT, DELETE }

function callEnvironmentRoute(
  method: keyof typeof environmentHandlers,
  userId: string,
  body: Record<string, unknown>
) {
  authMockFns.mockGetSession.mockResolvedValue({
    user: { id: userId },
    session: { id: generateId() },
  })
  return environmentHandlers[method](
    createMockRequest(method, body),
    createRouteContext({ id: workspaceId })
  )
}

async function expectLegacySecretUntouched() {
  expect(await storedValue(LEGACY)).toBe(ORIGINAL)
  expect(await credentialAdmins(LEGACY)).toEqual([])
}

/**
 * The `removedKeys` of each settings batch delete audited in the workspace (a single-secret delete
 * is audited against the secret instead). Audits are written after the response, so a test that
 * deletes through settings waits for its own row here: one landing after the next test's
 * `beforeEach` would be counted against that test.
 */
async function removedKeyAudits(): Promise<(string[] | undefined)[]> {
  const rows = await db
    .select({ metadata: auditLog.metadata })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.workspaceId, workspaceId),
        eq(auditLog.action, 'environment.deleted'),
        eq(auditLog.resourceId, workspaceId)
      )
    )
  return rows.map((row) => (row.metadata as { removedKeys?: string[] }).removedKeys)
}

describe('workspace secrets that predate the credential ACL', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      [adminId, writerId].map((id) => ({
        id,
        name: 'Legacy secret fixture',
        email: `${id}@legacy-secret.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Legacy secret fixture',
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
    await db.delete(auditLog).where(eq(auditLog.workspaceId, workspaceId))
    await db.delete(credential).where(eq(credential.workspaceId, workspaceId))
    const variables = { [LEGACY]: (await encryptSecret(ORIGINAL)).encrypted }
    await db
      .insert(workspaceEnvironment)
      .values({ id: generateId(), workspaceId, variables })
      .onConflictDoUpdate({ target: [workspaceEnvironment.workspaceId], set: { variables } })
  })

  afterAll(async () => {
    await db.delete(auditLog).where(eq(auditLog.workspaceId, workspaceId))
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(inArray(user.id, [adminId, writerId]))
  })

  it('refuses a writer who sets one through the secrets API', async () => {
    await expect(
      setSecretUseCase.execute({
        principal: writer,
        input: { workspaceId, name: LEGACY, scope: 'workspace', value: 'taken-over' },
      })
    ).rejects.toMatchObject({ detailCode: 'SECRET_ADMIN_ACCESS_REQUIRED' })
    await expectLegacySecretUntouched()
  })

  it('refuses a writer who deletes one through the secrets API', async () => {
    await expect(
      deleteSecretUseCase.execute({
        principal: writer,
        input: { workspaceId, name: LEGACY, scope: 'workspace' },
      })
    ).rejects.toMatchObject({ detailCode: 'SECRET_ADMIN_ACCESS_REQUIRED' })
    await expectLegacySecretUntouched()
  })

  it('refuses a writer who sets one alongside a new key in settings, saving neither', async () => {
    const response = await callEnvironmentRoute('PUT', writerId, {
      variables: { [LEGACY]: 'taken-over', NEW_KEY: 'new' },
    })

    expect(response.status).toBe(403)
    expect(await storedValue('NEW_KEY')).toBeUndefined()
    await expectLegacySecretUntouched()
  })

  it('refuses a writer who deletes one in settings', async () => {
    const response = await callEnvironmentRoute('DELETE', writerId, { keys: [LEGACY] })

    expect(response.status).toBe(403)
    await expectLegacySecretUntouched()
  })

  it.each([LEGACY, `{{${LEGACY}}}`])(
    'refuses a writer who claims one by creating its credential as %s',
    async (envKey) => {
      await expect(
        createWorkspaceCredential.execute({
          principal: writer,
          input: { workspaceId, type: 'env_workspace', envKey },
        })
      ).rejects.toMatchObject({ code: 'forbidden' })
      await expectLegacySecretUntouched()
    }
  )

  it('lets a workspace admin rotate one, then delete it', async () => {
    const result = await setSecretUseCase.execute({
      principal: admin,
      input: { workspaceId, name: LEGACY, scope: 'workspace', value: 'rotated' },
    })

    expect(result).toMatchObject({ created: false, secret: { envKey: LEGACY } })
    expect(await storedValue(LEGACY)).toBe('rotated')
    expect(await credentialAdmins(LEGACY)).toEqual([adminId])

    await deleteSecretUseCase.execute({
      principal: admin,
      input: { workspaceId, name: LEGACY, scope: 'workspace' },
    })
    expect(await storedValue(LEGACY)).toBeUndefined()
  })

  it('lets a workspace admin create the credential for one without changing its value', async () => {
    await createWorkspaceCredential.execute({
      principal: admin,
      input: { workspaceId, type: 'env_workspace', envKey: LEGACY },
    })

    expect(await storedValue(LEGACY)).toBe(ORIGINAL)
    expect(await credentialAdmins(LEGACY)).toEqual([adminId])
  })

  it('still lets a writer add a new secret and administer it', async () => {
    const set = (value: string) =>
      setSecretUseCase.execute({
        principal: writer,
        input: { workspaceId, name: 'NEW_KEY', scope: 'workspace', value },
      })

    expect(await set('first')).toMatchObject({ created: true })
    expect(await set('second')).toMatchObject({ created: false })
    expect(await storedValue('NEW_KEY')).toBe('second')
    expect(await credentialAdmins('NEW_KEY')).toEqual([writerId])
  })

  it('makes a writer the admin of a new secret named like an Object.prototype member', async () => {
    const save = (value: string) =>
      callEnvironmentRoute('PUT', writerId, { variables: { constructor: value } })

    expect((await save('first')).status).toBe(200)
    expect(await credentialAdmins('constructor')).toEqual([writerId])
    expect((await save('second')).status).toBe(200)
    expect(await storedValue('constructor')).toBe('second')
  })

  it('gives a legacy secret its credential when an admin rotates it in settings', async () => {
    const response = await callEnvironmentRoute('PUT', adminId, {
      variables: { [LEGACY]: 'rotated' },
    })

    expect(response.status).toBe(200)
    expect(await storedValue(LEGACY)).toBe('rotated')
    expect(await credentialAdmins(LEGACY)).toEqual([adminId])
  })

  it('keeps the credential of a named key that holds no value when settings removes a batch', async () => {
    await createWorkspaceCredential.execute({
      principal: admin,
      input: { workspaceId, type: 'env_workspace', envKey: 'UNSET_KEY' },
    })

    const response = await callEnvironmentRoute('DELETE', adminId, {
      keys: [LEGACY, 'UNSET_KEY'],
    })

    expect(response.status).toBe(200)
    expect(await storedValue(LEGACY)).toBeUndefined()
    expect(await credentialAdmins('UNSET_KEY')).toEqual([adminId])
    await expect.poll(removedKeyAudits).toEqual([[LEGACY]])
  })

  it('audits only the keys a settings batch actually removed', async () => {
    const response = await callEnvironmentRoute('DELETE', adminId, {
      keys: [LEGACY, 'NEVER_STORED'],
    })

    expect(response.status).toBe(200)
    await expect.poll(removedKeyAudits).toEqual([[LEGACY]])
  })

  /**
   * The settings route checks before the map lock; the delete rechecks under it, as the write
   * does, so a credential-admin grant revoked in between cannot be acted on. Called directly,
   * the lock-held check is the only one left standing between a writer and the legacy key.
   */
  it('refuses, under the map lock, a batch delete the caller may no longer make', async () => {
    const result = await deleteWorkspaceSecrets({
      workspaceId,
      names: [LEGACY],
      userId: writerId,
    })

    expect(result).toEqual({ unwritable: [LEGACY] })
    await expectLegacySecretUntouched()
  })
})
