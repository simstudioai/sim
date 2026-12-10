/** Real PostgreSQL transactions and local object storage for workspace file version history. */
import { mkdtempSync } from 'node:fs'
import { access, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { inspect } from 'node:util'
import { db, dbFor } from '@sim/db'
import { organization, user, workspace, workspaceFiles, workspaceFileVersion } from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { generateId } from '@sim/utils/id'
import { asc, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect } from 'vitest'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import {
  fetchWorkspaceFileBuffer,
  getWorkspaceFile,
  uploadWorkspaceFile,
} from '@/lib/uploads/contexts/workspace/file-manager'

interface FixtureStorage {
  root: string
}

const fixtures: ReturnType<typeof createKnowledgeAclFixtureIds>[] = []
let storage: FixtureStorage = { root: '' }

/**
 * Points local object storage at a fresh temp directory for the suite, and deletes every seeded
 * fixture, the directory, and the pools afterwards. `fixtureStorage` is the `vi.hoisted` object
 * the suite's `setup.server` mock reads.
 */
export function useFileVersionFixtures(fixtureStorage: FixtureStorage) {
  storage = fixtureStorage

  beforeAll(() => {
    fixtureStorage.root = mkdtempSync(path.join(tmpdir(), 'sim-file-versions-'))
  })

  afterAll(async () => {
    for (const ids of fixtures) {
      await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
      await db.delete(organization).where(eq(organization.id, ids.organizationId))
      await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
    }
    await rm(fixtureStorage.root, { recursive: true, force: true })
    await Promise.all([db.$client.end(), dbFor('cleanup').$client.end()])
  })
}

/**
 * Seeds a knowledge ACL fixture and uploads `content` as Alice's workspace file; returns the
 * fixture ids, the file id, and its first storage key.
 */
export async function seedFile(content: string, extension = 'txt') {
  const ids = createKnowledgeAclFixtureIds()
  fixtures.push(ids)
  await seedKnowledgeAclFixture(ids)
  const uploaded = await uploadWorkspaceFile(
    ids.workspaceId,
    ids.aliceId,
    Buffer.from(content),
    `notes-${generateId()}.${extension}`,
    extension === 'json' ? 'application/json' : 'text/plain',
    { notifyWorkspaceChange: false }
  )
  return { ...ids, fileId: uploaded.id, firstKey: uploaded.key }
}

/** The file's version rows, oldest first. */
export function versionRows(fileId: string) {
  return db
    .select()
    .from(workspaceFileVersion)
    .where(eq(workspaceFileVersion.fileId, fileId))
    .orderBy(asc(workspaceFileVersion.version))
}

/** Whether `key` exists in the suite's local object storage. */
export async function objectExists(key: string) {
  try {
    await access(path.join(storage.root, key))
    return true
  } catch {
    return false
  }
}

/** Reads, as text, the bytes stored under `key` for the file (capped at 1 KiB). */
export async function readVersionBytes(workspaceId: string, fileId: string, key: string) {
  const file = await getWorkspaceFile(workspaceId, fileId)
  if (!file) throw new Error('file missing')
  return (await fetchWorkspaceFileBuffer({ ...file, key }, { maxBytes: 1024 })).toString()
}

/**
 * Holds the file row locked while each operation starts and queues behind the lock, in order, then
 * releases it; asserts none of them rejected.
 */
export async function runContendedFileOperations(
  fileId: string,
  operations: (() => Promise<unknown>)[]
) {
  const ready = createDeferred<number>()
  const release = createDeferred<void>()
  const blocker = db.transaction(async (tx) => {
    await tx.select().from(workspaceFiles).where(eq(workspaceFiles.id, fileId)).for('update')
    const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
    ready.resolve(connection.pid)
    await release.promise
  })
  const blockerPid = await ready.promise
  const pending: Promise<PromiseSettledResult<unknown>[]>[] = []
  try {
    for (const operation of operations) {
      pending.push(Promise.allSettled([operation()]))
      await expect
        .poll(
          async () =>
            (
              await db.execute(
                sql`WITH RECURSIVE blocked(pid) AS (
                    SELECT pid FROM pg_stat_activity
                    WHERE ${blockerPid} = ANY(pg_blocking_pids(pid))
                    UNION
                    SELECT activity.pid FROM pg_stat_activity activity
                    JOIN blocked ON blocked.pid = ANY(pg_blocking_pids(activity.pid))
                  ) SELECT pid FROM blocked`
              )
            ).length,
          { timeout: 5000 }
        )
        .toBe(pending.length)
    }
  } finally {
    release.resolve()
    await blocker
    const rejected = (await Promise.all(pending))
      .flat()
      .filter((result) => result.status === 'rejected')
    expect(rejected, inspect(rejected, { depth: 8 })).toEqual([])
  }
}
