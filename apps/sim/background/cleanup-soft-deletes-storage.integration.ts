/**
 * The orphan knowledge-base binding sweep when object storage refuses deletes, against the
 * disposable TEST_DATABASE_URL database. Only the storage boundary is faked.
 */
import { dbFor } from '@sim/db'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { generateId } from '@sim/utils/id'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockDeleteFiles } = vi.hoisted(() => ({ mockDeleteFiles: vi.fn() }))

vi.mock('@/lib/uploads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/uploads')>()
  return {
    ...actual,
    isUsingCloudStorage: () => true,
    StorageService: { ...actual.StorageService, deleteFiles: mockDeleteFiles },
  }
})

import { runCleanupSoftDeletes } from '@/background/cleanup-soft-deletes'

const control = postgres(readTestDatabaseUrl(), { max: 2, onnotice: () => {} })
const userId = generateId()
const expired = '2020-01-01T00:00:00Z'

/** A workspace holding `count` aged bindings that no document references. */
async function seedOrphans(count: number) {
  const workspaceId = generateId()
  const keys = Array.from({ length: count }, (_, index) => `kb/${workspaceId}/${index}`)
  await control.begin(async (tx) => {
    await tx`INSERT INTO project (id, name, owner_id) VALUES (${workspaceId}, ${workspaceId}, ${userId})`
    await tx`INSERT INTO workspace (id, project_id, name, owner_id, billed_account_user_id)
      VALUES (${workspaceId}, ${workspaceId}, ${workspaceId}, ${userId}, ${userId})`
    for (const key of keys) {
      await tx`INSERT INTO workspace_files (id, key, user_id, workspace_id, context, original_name, content_type, uploaded_at)
        VALUES (${generateId()}, ${key}, ${userId}, ${workspaceId}, 'knowledge-base', 'orphan.txt', 'text/plain', ${expired})`
    }
  })
  return { workspaceId, keys }
}

async function liveKeys(workspaceId: string) {
  const rows = await control<{ key: string }[]>`
    SELECT key FROM workspace_files WHERE workspace_id = ${workspaceId} AND deleted_at IS NULL ORDER BY key`
  return rows.map(({ key }) => key)
}

const sweep = (workspaceId: string) =>
  runCleanupSoftDeletes({
    label: 'kb-orphans-storage-integration',
    plan: 'free',
    retentionHours: 24,
    workspaceIds: [workspaceId],
  })

const knowledgeDeletes = () =>
  mockDeleteFiles.mock.calls.filter(([, context]) => context === 'knowledge-base')

describe('Orphan knowledge-base binding sweep when storage refuses deletes', () => {
  beforeAll(async () => {
    await control`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
      VALUES (${userId}, 'Orphan storage', ${`${userId}@example.test`}, true, now(), now())`
  })

  beforeEach(() => {
    mockDeleteFiles.mockReset()
    mockDeleteFiles.mockImplementation(async (keys: string[]) => ({
      deleted: 0,
      failed: keys.map((key) => ({ key, error: 'storage unavailable' })),
    }))
  })

  afterAll(async () => {
    await control.begin(async (tx) => {
      await tx`DELETE FROM workspace_files WHERE user_id = ${userId}`
      await tx`DELETE FROM workspace WHERE owner_id = ${userId}`
      await tx`DELETE FROM project WHERE owner_id = ${userId}`
      await tx`DELETE FROM "user" WHERE id = ${userId}`
    })
    await Promise.all([control.end(), dbFor('cleanup').$client.end()])
  })

  it('keeps the binding of an object storage failed to delete, and sweeps the rest', async () => {
    const { workspaceId, keys } = await seedOrphans(3)
    const [kept] = keys
    mockDeleteFiles.mockImplementationOnce(async (batch: string[]) => ({
      deleted: batch.length - 1,
      failed: [{ key: kept, error: 'storage unavailable' }],
    }))

    await sweep(workspaceId)

    expect(await liveKeys(workspaceId)).toEqual([kept])
  })

  it('stops after a batch in which storage deleted nothing, leaving every binding for the next run', async () => {
    const { workspaceId, keys } = await seedOrphans(3)

    await sweep(workspaceId)

    expect(await liveKeys(workspaceId)).toEqual(keys)
    expect(knowledgeDeletes()).toHaveLength(1)
  })
})
