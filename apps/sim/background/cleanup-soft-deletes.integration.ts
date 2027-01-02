/**
 * Retention cleanup of deleted owned bodies (test sources, release notes) against the disposable TEST_DATABASE_URL database:
 * the foreign keys, the storage ledger, and the deletes all run for real.
 */
import { dbFor } from '@sim/db'
import { explainCaptured } from '@sim/db/testing/explain'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { generateId } from '@sim/utils/id'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prepareLegacyFileArchiveCleanup } from '@/lib/file-retention/legacy-archive'
import { runCleanupSoftDeletes } from '@/background/cleanup-soft-deletes'

const control = postgres(readTestDatabaseUrl(), { max: 2, onnotice: () => {} })
const userId = generateId()
const workspaceId = generateId()
const expired = '2020-01-01T00:00:00Z'

async function seedTest(deletedAt: string | null, sizeBytes: number) {
  const fileId = generateId()
  const testId = generateId()
  await control`INSERT INTO workspace_files (id, key, user_id, workspace_id, context, original_name, content_type, size_bytes, deleted_at)
    VALUES (${fileId}, ${`test/${workspaceId}/${fileId}`}, ${userId}, ${workspaceId}, 'test',
      ${`${testId}.test.js`}, 'text/javascript', ${sizeBytes}, ${deletedAt})`
  await control`INSERT INTO workflow_test (id, workspace_id, name, title, body_file_id, source_hash, deleted_at)
    VALUES (${testId}, ${workspaceId}, ${testId}, 'Fixture', ${fileId}, 'hash', ${deletedAt})`
  await control`INSERT INTO workflow_test_run (id, test_id, workspace_id, version, triggered_by_actor)
    VALUES (${generateId()}, ${testId}, ${workspaceId}, 'draft', ${control.json({ type: 'user' })})`
  return { fileId, testId }
}

async function seedRelease(deletedAt: string | null, sizeBytes: number, patch: number) {
  const fileId = generateId()
  const releaseId = generateId()
  await control`INSERT INTO workspace_files (id, key, user_id, workspace_id, context, original_name, content_type, size_bytes, deleted_at)
    VALUES (${fileId}, ${`changelog/${workspaceId}/${fileId}`}, ${userId}, ${workspaceId}, 'changelog',
      ${`${releaseId}.md`}, 'text/markdown', ${sizeBytes}, ${deletedAt})`
  await control`INSERT INTO changelog_release (id, workspace_id, title, version_major, version_minor, version_patch, bump_reason, body_file_id)
    VALUES (${releaseId}, ${workspaceId}, 'Fixture', 1, 0, ${patch}, 'fixture', ${fileId})`
  await control`INSERT INTO changelog_change (id, release_id, position, text)
    VALUES (${generateId()}, ${releaseId}, 0, 'fixture change')`
  await control`UPDATE workspace SET storage_used_bytes = storage_used_bytes + ${sizeBytes} WHERE id = ${workspaceId}`
  await control`UPDATE user_stats SET storage_used_bytes = storage_used_bytes + ${sizeBytes} WHERE user_id = ${userId}`
  return { fileId, releaseId }
}

afterAll(() => Promise.all([control.end(), dbFor('cleanup').$client.end()]))

describe('Retention cleanup of deleted owned bodies', () => {
  beforeAll(async () => {
    await control.begin(async (tx) => {
      await tx`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
        VALUES (${userId}, 'Test cleanup fixture', ${`${userId}@example.test`}, true, now(), now())`
      await tx`INSERT INTO user_stats (id, user_id, storage_used_bytes)
        VALUES (${generateId()}, ${userId}, 100)`
      await tx`INSERT INTO project (id, name, owner_id)
        VALUES (${workspaceId}, 'Test cleanup project', ${userId})`
      await tx`INSERT INTO workspace (id, project_id, name, owner_id, billed_account_user_id, storage_used_bytes)
        VALUES (${workspaceId}, ${workspaceId}, 'Test cleanup fixtures', ${userId}, ${userId}, 100)`
    })
  })

  afterAll(async () => {
    await control.begin(async (tx) => {
      await tx`DELETE FROM workspace WHERE id = ${workspaceId}`
      await tx`DELETE FROM project WHERE id = ${workspaceId} AND owner_id = ${userId}`
      await tx`DELETE FROM "user" WHERE id = ${userId}`
    })
  })

  it('purges an expired test with its source and releases the source bytes', async () => {
    const deleted = await seedTest(expired, 40)
    const live = await seedTest(null, 60)

    await runCleanupSoftDeletes({
      label: 'tests-integration',
      plan: 'free',
      retentionHours: 24,
      workspaceIds: [workspaceId],
    })

    const tests = await control<
      { id: string }[]
    >`SELECT id FROM workflow_test WHERE workspace_id = ${workspaceId}`
    expect(tests.map(({ id }) => id)).toEqual([live.testId])
    const files = await control<
      { id: string }[]
    >`SELECT id FROM workspace_files WHERE workspace_id = ${workspaceId}`
    expect(files.map(({ id }) => id)).toEqual([live.fileId])
    const runs = await control`SELECT 1 FROM workflow_test_run WHERE test_id = ${deleted.testId}`
    expect(runs).toHaveLength(0)
    const [ws] = await control<
      { storage_used_bytes: number }[]
    >`SELECT storage_used_bytes::int FROM workspace WHERE id = ${workspaceId}`
    expect(ws.storage_used_bytes).toBe(60)
    const [stats] = await control<
      { storage_used_bytes: number }[]
    >`SELECT storage_used_bytes::int FROM user_stats WHERE user_id = ${userId}`
    expect(stats.storage_used_bytes).toBe(60)
  })

  it('purges an expired release body with its release and releases the body bytes', async () => {
    const [before] = await control<
      { storage_used_bytes: number }[]
    >`SELECT storage_used_bytes::int FROM workspace WHERE id = ${workspaceId}`
    const deleted = await seedRelease(expired, 25, 0)
    const live = await seedRelease(null, 10, 1)

    await runCleanupSoftDeletes({
      label: 'changelog-integration',
      plan: 'free',
      retentionHours: 24,
      workspaceIds: [workspaceId],
    })

    const releases = await control<
      { id: string }[]
    >`SELECT id FROM changelog_release WHERE workspace_id = ${workspaceId}`
    expect(releases.map(({ id }) => id)).toEqual([live.releaseId])
    const changes =
      await control`SELECT 1 FROM changelog_change WHERE release_id = ${deleted.releaseId}`
    expect(changes).toHaveLength(0)
    const bodies = await control`SELECT 1 FROM workspace_files WHERE id = ${deleted.fileId}`
    expect(bodies).toHaveLength(0)
    const [ws] = await control<
      { storage_used_bytes: number }[]
    >`SELECT storage_used_bytes::int FROM workspace WHERE id = ${workspaceId}`
    expect(ws.storage_used_bytes).toBe(before.storage_used_bytes + 10)
  })
})

describe('Retention lookup of expired files', () => {
  const prefix = generateId()
  /** Owners 1 to 50 hold only live files; 51 to 100 hold every expired one. */
  const ids = Array.from({ length: 50 }, (_, index) => `${prefix}-${index + 1}`)

  beforeAll(async () => {
    await control.begin(async (tx) => {
      const owners = tx`SELECT ${prefix} || '-' || n AS id FROM generate_series(1, 100) n`
      await tx`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
        VALUES (${prefix}, 'Retention lookup', ${`${prefix}@example.test`}, true, now(), now())`
      await tx`INSERT INTO organization (id, name, slug) SELECT id, id, id FROM (${owners}) o`
      await tx`INSERT INTO project (id, name, owner_id) SELECT id, id, ${prefix} FROM (${owners}) o`
      await tx`INSERT INTO workspace (id, project_id, name, owner_id, billed_account_user_id)
        SELECT id, id, id, ${prefix}, ${prefix} FROM (${owners}) o`
      await tx`
        INSERT INTO workspace_files (id, key, user_id, workspace_id, organization_id, context, original_name, content_type, deleted_at)
        SELECT f.id, f.id, ${prefix}, CASE WHEN NOT f.org THEN f.owner END, CASE WHEN f.org THEN f.owner END,
          'knowledge-base', f.id, 'text/plain', f.deleted_at
        FROM (
          SELECT ${prefix} || '-file-' || n AS id, n % 2 = 0 AS org,
            ${prefix} || '-' || CASE WHEN n <= 5000 THEN 51 ELSE 1 END + (n / 2) % 50 AS owner,
            CASE WHEN n <= 5000 THEN timestamp '2020-01-01' + n * interval '1 minute' END AS deleted_at
          FROM generate_series(1, 25000) n
        ) f`
    })
    await control`ANALYZE workspace_files`
  })

  afterAll(async () => {
    await control.begin(async (tx) => {
      await tx`DELETE FROM workspace_files WHERE user_id = ${prefix}`
      await tx`DELETE FROM workspace WHERE owner_id = ${prefix}`
      await tx`DELETE FROM project WHERE owner_id = ${prefix}`
      await tx`DELETE FROM organization WHERE id LIKE ${`${prefix}-%`}`
      await tx`DELETE FROM "user" WHERE id = ${prefix}`
    })
  })

  it.each(['workspace', 'organization'] as const)(
    "finds one %s batch without reading other owners' deleted files",
    async (kind) => {
      const nodes = await explainCaptured(
        dbFor('cleanup'),
        () =>
          prepareLegacyFileArchiveCleanup(
            { kind, ids },
            { plan: 'free', cutoff: new Date('2020-06-01T00:00:00Z'), label: 'plan' }
          ),
        { match: /from "workspace_files"/, analyze: true }
      )

      const rowsRead = nodes.map(
        (node) => (node['Actual Rows'] ?? 0) + (node['Rows Removed by Filter'] ?? 0)
      )
      expect(Math.max(...rowsRead)).toBe(0)
    }
  )
})

describe('Orphan knowledge-base binding sweep', () => {
  const prefix = generateId()
  const workspaceId = `${prefix}-ws`
  const otherWorkspaceId = `${prefix}-other`
  const knowledgeBaseId = `${prefix}-kb`
  const key = (name: string) => `kb/${prefix}/${name}`
  const sweep = () =>
    runCleanupSoftDeletes({
      label: 'kb-orphans-integration',
      plan: 'free',
      retentionHours: 24,
      workspaceIds: [workspaceId],
    })

  beforeAll(async () => {
    await control.begin(async (tx) => {
      await tx`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
        VALUES (${prefix}, 'Orphan sweep', ${`${prefix}@example.test`}, true, now(), now())`
      for (const id of [workspaceId, otherWorkspaceId]) {
        await tx`INSERT INTO project (id, name, owner_id) VALUES (${id}, ${id}, ${prefix})`
        await tx`INSERT INTO workspace (id, project_id, name, owner_id, billed_account_user_id)
          VALUES (${id}, ${id}, ${id}, ${prefix}, ${prefix})`
      }
      await tx`INSERT INTO knowledge_base (id, workspace_id, user_id, name)
        VALUES (${knowledgeBaseId}, ${workspaceId}, ${prefix}, 'Orphan sweep')`
      await tx`
        INSERT INTO workspace_files (id, key, user_id, workspace_id, context, original_name, content_type, uploaded_at)
        VALUES
          (${`${prefix}-orphan`}, ${key('orphan')}, ${prefix}, ${workspaceId}, 'knowledge-base', 'orphan.txt', 'text/plain', ${expired}),
          (${`${prefix}-bound`}, ${key('bound')}, ${prefix}, ${workspaceId}, 'knowledge-base', 'bound.txt', 'text/plain', ${expired}),
          (${`${prefix}-fresh`}, ${key('fresh')}, ${prefix}, ${workspaceId}, 'knowledge-base', 'fresh.txt', 'text/plain', now())`
      await tx`INSERT INTO document (id, knowledge_base_id, filename, file_url, storage_key, file_size, mime_type, processing_status)
        VALUES (${`${prefix}-doc`}, ${knowledgeBaseId}, 'bound.txt', ${key('bound')}, ${key('bound')}, 1, 'text/plain', 'completed')`
      await tx`
        INSERT INTO workspace_files (id, key, user_id, workspace_id, context, original_name, content_type, uploaded_at)
        SELECT ${prefix} || '-noise-' || n, ${prefix} || '/noise/' || n, ${prefix},
          CASE WHEN n <= 3000 THEN ${workspaceId} ELSE ${otherWorkspaceId} END,
          CASE WHEN n <= 3000 THEN 'execution' ELSE 'knowledge-base' END,
          'noise.txt', 'text/plain', ${expired}
        FROM generate_series(1, 6000) n`
    })
    // Rows other suites deleted stay in the indexes until a vacuum, as autovacuum would clear them.
    await control`VACUUM (ANALYZE) workspace_files, document`
  })

  afterAll(async () => {
    await control.begin(async (tx) => {
      await tx`DELETE FROM document WHERE knowledge_base_id = ${knowledgeBaseId}`
      await tx`DELETE FROM knowledge_base WHERE id = ${knowledgeBaseId}`
      await tx`DELETE FROM workspace_files WHERE user_id = ${prefix}`
      await tx`DELETE FROM workspace WHERE owner_id = ${prefix}`
      await tx`DELETE FROM project WHERE owner_id = ${prefix}`
      await tx`DELETE FROM "user" WHERE id = ${prefix}`
    })
  })

  it('soft-deletes only bindings past the grace window that no document references', async () => {
    await sweep()

    const rows = await control<{ id: string; swept: boolean }[]>`
      SELECT id, deleted_at IS NOT NULL AS swept FROM workspace_files
      WHERE workspace_id = ${workspaceId} AND context = 'knowledge-base' ORDER BY id`
    expect(rows).toEqual([
      { id: `${prefix}-bound`, swept: false },
      { id: `${prefix}-fresh`, swept: false },
      { id: `${prefix}-orphan`, swept: true },
    ])
    const [{ live }] = await control<{ live: number }[]>`
      SELECT count(*)::int AS live FROM workspace_files
      WHERE user_id = ${prefix} AND id LIKE ${`${prefix}-noise-%`} AND deleted_at IS NULL`
    expect(live).toBe(6000)
  })

  it("reads only the workspace's live bindings, not its other files or other workspaces' bindings", async () => {
    const nodes = await explainCaptured(dbFor('cleanup'), sweep, {
      match: /NOT EXISTS \(\s*SELECT 1 FROM "document"/,
      analyze: true,
    })

    // Only the workspace_files side: the document probe reads whatever documents other suites left.
    const bindingNodes = nodes.filter(
      (node) =>
        node['Relation Name'] === 'workspace_files' ||
        node['Index Name']?.startsWith('workspace_files_')
    )
    const rowsRead = bindingNodes.map(
      (node) => (node['Actual Rows'] ?? 0) + (node['Rows Removed by Filter'] ?? 0)
    )
    const plan = nodes.map((node) => [node['Node Type'], node['Index Name'], node['Index Cond']])
    expect(rowsRead.length, JSON.stringify(plan)).toBeGreaterThan(0)
    expect(Math.max(...rowsRead), JSON.stringify(plan)).toBeLessThanOrEqual(2)
  })
})
