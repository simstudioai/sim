/**
 * The credentials API creates an `env_workspace` record for a name that has no stored value yet,
 * and its creator becomes the record's admin. Against real PostgreSQL: whoever saves the first value
 * under someone else's reserved name becomes its only admin, through every surface that saves
 * secrets, and nothing the reserver set up or started before that save lets them see the value. The
 * person who reserved a name can still fill it and keep the admins they chose. A settings save that
 * expects a name to have no value changes nothing once someone else has filled it.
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
import { createDeferred } from '@sim/testing/helpers/deferred'
import { createRouteContext } from '@sim/testing/helpers/http'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/posthog/server', () => posthogServerMock)
vi.mock('@/lib/auth', () => authMock)

import { encryptSecret } from '@/lib/core/security/encryption'
import {
  createWorkspaceCredential,
  updateWorkspaceCredentialUseCase,
} from '@/lib/credentials/application/crud'
import { upsertCredentialMemberUseCase } from '@/lib/credentials/application/members'
import { lockWorkspaceEnvMap } from '@/lib/credentials/env-locks'
import {
  createWorkspaceEnvCredentials,
  getUnsetWorkspaceEnvKeys,
} from '@/lib/credentials/environment'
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

async function environmentShownTo(userId: string) {
  authMockFns.mockGetSession.mockResolvedValue({
    user: { id: userId },
    session: { id: generateId() },
  })
  const response = await GET(createMockRequest('GET'), createRouteContext({ id: workspaceId }))
  expect(response.status).toBe(200)
  const body = (await response.json()) as {
    data: { workspace: Record<string, string>; unsetWorkspace: string[] }
  }
  return body.data
}

async function valueShownTo(userId: string, name: string): Promise<string | undefined> {
  return (await environmentShownTo(userId)).workspace[name]
}

async function saveInSettings(
  userId: string,
  variables: Record<string, string>,
  expectUnset?: string[]
): Promise<Response> {
  authMockFns.mockGetSession.mockResolvedValue({
    user: { id: userId },
    session: { id: generateId() },
  })
  return PUT(
    createMockRequest('PUT', { variables, expectUnset }),
    createRouteContext({ id: workspaceId })
  )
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

async function credentialRecord(name: string) {
  const [record] = await db
    .select({ id: credential.id })
    .from(credential)
    .where(and(eq(credential.workspaceId, workspaceId), eq(credential.envKey, name)))
  if (!record) throw new Error(`No credential record for ${name}`)
  return record
}

/** The reserver sharing admin before any value exists, as the credential members API allows. */
async function makeAdmin(name: string, userId: string) {
  const { id } = await credentialRecord(name)
  await db
    .update(credentialMember)
    .set({ role: 'admin' })
    .where(and(eq(credentialMember.credentialId, id), eq(credentialMember.userId, userId)))
}

/** Resolves once at least `count` sessions wait for a lock that `blockerPid` holds. */
async function untilBlocked(blockerPid: number, count: number) {
  await vi.waitFor(
    async () => {
      const waiting = await db.execute<{ pid: number }>(sql`
        SELECT pid FROM pg_stat_activity
        WHERE datname = current_database()
          AND ${blockerPid}::int = ANY(pg_blocking_pids(pid))
      `)
      expect(waiting.length).toBeGreaterThanOrEqual(count)
    },
    { timeout: 5_000, interval: 25 }
  )
}

/**
 * Requests the reserver starts while still admin of the empty record, each with the error that
 * refuses it. Started while the first save holds its transaction open, each must wait for that
 * save and then be refused.
 */
const reserverRequests: ReadonlyArray<
  readonly [string, (credentialId: string) => Promise<unknown>, RegExp]
> = [
  [
    'keep themselves admin',
    (credentialId) =>
      upsertCredentialMemberUseCase.execute({
        principal: writer,
        input: { credentialId, userId: writerId, role: 'admin' },
      }),
    /Credential admin permission required/,
  ],
  [
    'mark the value visible through the credentials API',
    (credentialId) =>
      updateWorkspaceCredentialUseCase.execute({
        principal: writer,
        input: { credentialId, unredacted: true },
      }),
    /Credential admin permission required/,
  ],
  [
    'mark the value visible through the secrets API',
    () =>
      setSecretUseCase.execute({
        principal: writer,
        input: { workspaceId, name: RESERVED, scope: 'workspace', unredacted: true },
      }),
    /Credential admin permission required/,
  ],
  [
    'replace the value and mark it visible through the secrets API',
    () =>
      setSecretUseCase.execute({
        principal: writer,
        input: {
          workspaceId,
          name: RESERVED,
          scope: 'workspace',
          value: 'reserver-value',
          unredacted: true,
        },
      }),
    /Credential admin permission required/,
  ],
  [
    'replace the value in settings',
    async () => {
      const response = await saveInSettings(writerId, { [RESERVED]: 'reserver-value' })
      if (!response.ok) throw new Error(((await response.json()) as { error: string }).error)
    },
    /You must be an admin of these secrets/,
  ],
]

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

  it('lists a name with no value only to people who can see its record, until it has one', async () => {
    expect((await saveInSettings(adminId, { OTHER_KEY: 'other-value' })).status).toBe(200)
    await reserveAsWriter(RESERVED)
    expect((await environmentShownTo(teammateId)).unsetWorkspace).toEqual([RESERVED])

    const { id } = await credentialRecord(RESERVED)
    await db
      .delete(credentialMember)
      .where(
        and(
          eq(credentialMember.credentialId, id),
          inArray(credentialMember.userId, [adminId, teammateId])
        )
      )

    expect((await environmentShownTo(writerId)).unsetWorkspace).toEqual([RESERVED])
    expect((await environmentShownTo(adminId)).unsetWorkspace).toEqual([RESERVED])
    expect((await environmentShownTo(teammateId)).unsetWorkspace).toEqual([])
    const allUnset = () =>
      getUnsetWorkspaceEnvKeys(workspaceId, adminId, { isWorkspaceAdmin: true })
    expect(await allUnset()).toEqual([RESERVED])

    expect((await saveInSettings(writerId, { [RESERVED]: VALUE })).status).toBe(200)

    expect(await allUnset()).toEqual([])

    for (const userId of [writerId, adminId]) {
      expect(await environmentShownTo(userId)).toMatchObject({
        workspace: { [RESERVED]: VALUE },
        unsetWorkspace: [],
      })
    }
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

  it('hides the value from the reserver who marked the name visible before it had a value', async () => {
    await reserveAsWriter(RESERVED)
    await updateWorkspaceCredentialUseCase.execute({
      principal: writer,
      input: { credentialId: (await credentialRecord(RESERVED)).id, unredacted: true },
    })

    expect((await saveInSettings(adminId, { [RESERVED]: VALUE })).status).toBe(200)

    expect(await valueShownTo(writerId, RESERVED)).toBe('')
  })

  it.each(reserverRequests)(
    'refuses the reserver a request to %s that lands after the first value is saved',
    async (_, request, refusal) => {
      await reserveAsWriter(RESERVED)
      const { id } = await credentialRecord(RESERVED)
      const { encrypted } = await encryptSecret(VALUE)
      const held = createDeferred<number>()
      const release = createDeferred<void>()
      const pending: Promise<unknown>[] = []
      try {
        const save = db.transaction(async (tx) => {
          await lockWorkspaceEnvMap(tx, workspaceId)
          await tx.insert(workspaceEnvironment).values({
            id: generateId(),
            workspaceId,
            variables: { [RESERVED]: encrypted },
          })
          await createWorkspaceEnvCredentials({
            workspaceId,
            newKeys: [RESERVED],
            actingUserId: adminId,
            executor: tx,
          })
          const [connection] = await tx.execute<{ pid: number }>(
            sql`SELECT pg_backend_pid() AS pid`
          )
          held.resolve(connection.pid)
          await release.promise
        })
        pending.push(save)
        void save.catch((error: unknown) => held.reject(error))
        const blockerPid = await held.promise

        const late = request(id)
        pending.push(late)
        void late.catch(() => undefined)
        await untilBlocked(blockerPid, 1)
        release.resolve()
        await save

        await expect(late).rejects.toThrow(refusal)
        expect(await credentialRoles(RESERVED)).toEqual({
          [adminId]: 'admin',
          [writerId]: 'member',
          [teammateId]: 'member',
        })
        expect(await valueShownTo(writerId, RESERVED)).toBe('')
        expect(await valueShownTo(adminId, RESERVED)).toBe(VALUE)
      } finally {
        release.resolve()
        await Promise.allSettled(pending)
      }
    }
  )

  it('refuses a whole save that expects a name to be empty when a save ahead of it fills the name', async () => {
    await reserveAsWriter(RESERVED)
    const adminSave = { [RESERVED]: VALUE, OTHER_KEY: 'other-value' }
    const held = createDeferred<number>()
    const release = createDeferred<void>()
    const pending: Promise<unknown>[] = []
    try {
      const holder = db.transaction(async (tx) => {
        await lockWorkspaceEnvMap(tx, workspaceId)
        const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        held.resolve(connection.pid)
        await release.promise
      })
      pending.push(holder)
      void holder.catch((error: unknown) => held.reject(error))
      const blockerPid = await held.promise

      /** Lock waiters are served in order, so the reserver's save commits first. */
      const first = saveInSettings(writerId, { [RESERVED]: 'writer-value' }, [RESERVED])
      pending.push(first)
      await untilBlocked(blockerPid, 1)
      const second = saveInSettings(adminId, adminSave, [RESERVED, 'OTHER_KEY'])
      pending.push(second)
      await untilBlocked(blockerPid, 2)
      release.resolve()

      expect((await first).status).toBe(200)
      const refusal = await second
      expect(refusal.status).toBe(409)
      expect(await refusal.json()).toEqual({
        error: expect.stringContaining(`"${RESERVED}"`),
        alreadySet: [RESERVED],
        requestId: expect.any(String),
      })
    } finally {
      release.resolve()
      await Promise.allSettled(pending)
    }

    expect((await environmentShownTo(adminId)).workspace).toEqual({ [RESERVED]: 'writer-value' })

    expect((await saveInSettings(adminId, adminSave, ['OTHER_KEY'])).status).toBe(200)
    expect((await environmentShownTo(adminId)).workspace).toEqual(adminSave)
  })

  it('accepts a repeat of a save that landed without its caller hearing back', async () => {
    const save = () => saveInSettings(adminId, { NEW_KEY: VALUE }, ['NEW_KEY'])
    expect((await save()).status).toBe(200)

    expect((await save()).status).toBe(200)
  })

  it('refuses, rather than fails, when the value in the way cannot be decrypted', async () => {
    await db.insert(workspaceEnvironment).values({
      id: generateId(),
      workspaceId,
      variables: { DAMAGED_KEY: 'not-ciphertext' },
    })

    const response = await saveInSettings(adminId, { DAMAGED_KEY: VALUE }, ['DAMAGED_KEY'])

    expect(response.status).toBe(409)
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
