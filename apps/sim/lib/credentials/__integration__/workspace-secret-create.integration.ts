/**
 * Creating a workspace secret with its value, against real PostgreSQL: the value and its
 * `env_workspace` credential are written together or not at all, and the value's write is audited
 * as an environment update; a name another secret holds, with or without a credential, is refused
 * without touching its value, and a member whose permission group withholds Secrets is refused
 * before anything is written.
 */
import { AuditAction } from '@sim/audit'
import { db } from '@sim/db'
import {
  auditLog,
  credential,
  credentialMember,
  member,
  organization,
  permissionGroup,
  permissionGroupWorkspace,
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
const organizationId = generateId()
const governedWorkspaceId = generateId()
const admin = createSessionPrincipal({ userId: adminId, sessionId: generateId() })
const writer = createSessionPrincipal({ userId: writerId, sessionId: generateId() })

function create(principal: typeof admin, envKey: string, value: string, target = workspaceId) {
  return createWorkspaceCredential.execute({
    principal,
    input: {
      workspaceId: target,
      type: 'env_workspace',
      envKey,
      value,
      description: 'Billing API',
    },
  })
}

async function storedValue(name: string, target = workspaceId): Promise<string | undefined> {
  const [row] = await db
    .select({ variables: workspaceEnvironment.variables })
    .from(workspaceEnvironment)
    .where(eq(workspaceEnvironment.workspaceId, target))
  const encrypted = (row?.variables as Record<string, string> | undefined)?.[name]
  return encrypted === undefined ? undefined : (await decryptSecret(encrypted)).decrypted
}

function credentialsNamed(name: string, target = workspaceId) {
  return db
    .select({ id: credential.id, description: credential.description })
    .from(credential)
    .where(and(eq(credential.workspaceId, target), eq(credential.envKey, name)))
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
    await db
      .delete(auditLog)
      .where(inArray(auditLog.workspaceId, [workspaceId, governedWorkspaceId]))
    await deleteWorkspaceFixture(db, inArray(workspace.id, [workspaceId, governedWorkspaceId]))
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(inArray(user.id, [adminId, writerId]))
  })

  it('stores the value and its credential, audited, with the writer as its admin', async () => {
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
    await expect
      .poll(() =>
        db
          .select({ actorId: auditLog.actorId, metadata: auditLog.metadata })
          .from(auditLog)
          .where(
            and(
              eq(auditLog.workspaceId, workspaceId),
              eq(auditLog.action, AuditAction.ENVIRONMENT_UPDATED)
            )
          )
      )
      .toEqual([
        { actorId: writerId, metadata: expect.objectContaining({ updatedKeys: ['BILLING_KEY'] }) },
      ])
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

  it('refuses a member whose permission group withholds Secrets, writing nothing', async () => {
    await db.insert(organization).values({
      id: organizationId,
      name: 'Secret create fixture',
      slug: organizationId,
      createdAt: new Date(),
    })
    await db.insert(member).values([
      { id: generateId(), organizationId, userId: adminId, role: 'owner', createdAt: new Date() },
      { id: generateId(), organizationId, userId: writerId, role: 'member', createdAt: new Date() },
    ])
    await insertWorkspaceFixture(db, {
      id: governedWorkspaceId,
      organizationId,
      ownerId: adminId,
      billedAccountUserId: adminId,
      workspaceMode: 'organization',
      name: 'Secret create fixture',
    })
    await db.insert(permissions).values({
      id: generateId(),
      entityType: 'workspace',
      entityId: governedWorkspaceId,
      userId: writerId,
      permissionType: 'write',
    })
    const groupId = generateId()
    await db.insert(permissionGroup).values({
      id: groupId,
      organizationId,
      createdBy: adminId,
      name: 'Secrets withheld',
      config: { hideSecretsTab: true },
      membershipMode: 'inherit',
    })
    await db.insert(permissionGroupWorkspace).values({
      id: generateId(),
      permissionGroupId: groupId,
      workspaceId: governedWorkspaceId,
      organizationId,
    })

    const refusal = create(writer, 'BILLING_KEY', 'sk-withheld', governedWorkspaceId)
    await expect(refusal).rejects.toMatchObject({
      name: 'PermissionGroupCapabilityError',
      capability: 'secrets.manage',
    })
    expect(await storedValue('BILLING_KEY', governedWorkspaceId)).toBeUndefined()
    expect(await credentialsNamed('BILLING_KEY', governedWorkspaceId)).toEqual([])
  })
})
