/**
 * The credentials API creates an `env_workspace` record for a name that has no stored value yet,
 * and its creator becomes the record's admin. Against real PostgreSQL: whoever saves the first value
 * under someone else's reserved name becomes its only admin, through every surface that saves
 * secrets, while the person who reserved a name can still fill it and keep the admins they chose.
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
import { createRouteContext } from '@sim/testing/helpers/http'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/posthog/server', () => posthogServerMock)
vi.mock('@/lib/auth', () => authMock)

import { createWorkspaceCredential } from '@/lib/credentials/application/crud'
import { setSecretUseCase } from '@/lib/secrets/application/use-cases'
import { GET, PUT } from '@/app/api/workspaces/[id]/environment/route'

const RESERVED = 'RESERVED_KEY'
const VALUE = 'admin-value'

const adminId = generateId()
const writerId = generateId()
const teammateId = generateId()
const workspaceId = generateId()
const admin = createSessionPrincipal({ userId: adminId, sessionId: generateId() })
const writer = createSessionPrincipal({ userId: writerId, sessionId: generateId() })

async function credentialRoles(name: string): Promise<Record<string, string>> {
  const rows = await db
    .select({ userId: credentialMember.userId, role: credentialMember.role })
    .from(credentialMember)
    .innerJoin(credential, eq(credential.id, credentialMember.credentialId))
    .where(
      and(
        eq(credential.workspaceId, workspaceId),
        eq(credential.envKey, name),
        eq(credentialMember.status, 'active')
      )
    )
  return Object.fromEntries(rows.map((row) => [row.userId, row.role]))
}

async function valueShownTo(userId: string, name: string): Promise<string | undefined> {
  authMockFns.mockGetSession.mockResolvedValue({ user: { id: userId } })
  const response = await GET(createMockRequest('GET'), createRouteContext({ id: workspaceId }))
  expect(response.status).toBe(200)
  const body = (await response.json()) as { data: { workspace: Record<string, string> } }
  return body.data.workspace[name]
}

function saveInSettings(userId: string, variables: Record<string, string>) {
  authMockFns.mockGetSession.mockResolvedValue({ user: { id: userId } })
  return PUT(createMockRequest('PUT', { variables }), createRouteContext({ id: workspaceId }))
}

function setSecret(principal: typeof admin, name: string, value: string) {
  return setSecretUseCase.execute({
    principal,
    input: { workspaceId, name, scope: 'workspace', value },
  })
}

async function reserveAsWriter(name: string) {
  await createWorkspaceCredential.execute({
    principal: writer,
    input: { workspaceId, type: 'env_workspace', envKey: name },
  })
  expect(await credentialRoles(name)).toEqual({
    [writerId]: 'admin',
    [adminId]: 'member',
    [teammateId]: 'member',
  })
}

/** The reserver sharing admin before any value exists, as the credential members API allows. */
async function makeAdmin(name: string, userId: string) {
  const [record] = await db
    .select({ id: credential.id })
    .from(credential)
    .where(and(eq(credential.workspaceId, workspaceId), eq(credential.envKey, name)))
  if (!record) throw new Error(`No credential record for ${name}`)
  await db
    .update(credentialMember)
    .set({ role: 'admin' })
    .where(and(eq(credentialMember.credentialId, record.id), eq(credentialMember.userId, userId)))
}

describe('workspace secret names reserved before they have a value', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      [adminId, writerId, teammateId].map((id) => ({
        id,
        name: 'Reserved secret fixture',
        email: `${id}@reserved-secret.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Reserved secret fixture',
      ownerId: adminId,
      billedAccountUserId: adminId,
    })
    await db.insert(permissions).values(
      [
        { userId: adminId, permissionType: 'admin' as const },
        { userId: writerId, permissionType: 'write' as const },
        { userId: teammateId, permissionType: 'write' as const },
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
    await db.delete(user).where(inArray(user.id, [adminId, writerId, teammateId]))
  })

  it('hides the value from everyone the reserver made admin when an admin sets it through the secrets API', async () => {
    await reserveAsWriter(RESERVED)
    await makeAdmin(RESERVED, teammateId)

    await setSecret(admin, RESERVED, VALUE)

    expect(await credentialRoles(RESERVED)).toEqual({
      [adminId]: 'admin',
      [writerId]: 'member',
      [teammateId]: 'member',
    })
    expect(await valueShownTo(writerId, RESERVED)).toBe('')
    expect(await valueShownTo(teammateId, RESERVED)).toBe('')
    expect(await valueShownTo(adminId, RESERVED)).toBe(VALUE)
  })

  it('hides the value from the reserver when an admin they made co-admin saves it in settings', async () => {
    await reserveAsWriter(RESERVED)
    await makeAdmin(RESERVED, adminId)

    expect((await saveInSettings(adminId, { [RESERVED]: VALUE })).status).toBe(200)

    expect(await credentialRoles(RESERVED)).toEqual({
      [adminId]: 'admin',
      [writerId]: 'member',
      [teammateId]: 'member',
    })
    expect(await valueShownTo(writerId, RESERVED)).toBe('')
  })

  it('keeps the admins the reserver chose when they set the value themselves', async () => {
    await reserveAsWriter(RESERVED)
    await makeAdmin(RESERVED, teammateId)

    await setSecret(writer, RESERVED, 'writer-value')

    expect(await credentialRoles(RESERVED)).toEqual({
      [writerId]: 'admin',
      [teammateId]: 'admin',
      [adminId]: 'member',
    })
    expect(await valueShownTo(teammateId, RESERVED)).toBe('writer-value')
  })

  it('leaves the roles of a secret that already has a value when an admin changes it', async () => {
    await setSecret(writer, 'WRITER_KEY', 'first')

    await setSecret(admin, 'WRITER_KEY', 'rotated')

    expect(await credentialRoles('WRITER_KEY')).toEqual({
      [writerId]: 'admin',
      [adminId]: 'member',
      [teammateId]: 'member',
    })
    expect(await valueShownTo(writerId, 'WRITER_KEY')).toBe('rotated')
  })
})
