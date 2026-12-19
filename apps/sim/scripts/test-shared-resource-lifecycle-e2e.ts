import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { assertDisposableTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId, generateShortId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import { truncate } from '@sim/utils/string'
import { makeSignature } from 'better-auth/crypto'
import postgres from 'postgres'
import { getKnowledgeBaseContract } from '@/lib/api/contracts/knowledge'
import { getTableContract } from '@/lib/api/contracts/tables'
import { getAccountDeletionPlanContract } from '@/lib/api/contracts/user'
import { v2ListFileVersionsContract } from '@/lib/api/contracts/v2/file-versions'
import { readWorkspaceFileContract } from '@/lib/api/contracts/workspace-files'
import { WORKSPACE_FILE_STORAGE_CLEANUP_OUTBOX_EVENT } from '@/lib/uploads/contexts/workspace/file-outbox-events'

/** Real HTTP lifecycle exercise; SQL seeds identities, access fixtures, and a provider-independent document. */
const logger = createLogger('SharedResourceLifecycleE2E')
function required(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly supplied`)
  return value
}
const baseUrl = new URL(required('LIFECYCLE_E2E_BASE_URL'))
assert(['localhost', '127.0.0.1', '[::1]'].includes(baseUrl.hostname))
assert.equal(baseUrl.protocol, 'http:')
const databaseUrl = assertDisposableTestDatabaseUrl(required('LIFECYCLE_E2E_DATABASE_URL'))
const authSecret = required('LIFECYCLE_E2E_AUTH_SECRET')
const adminKey = required('LIFECYCLE_E2E_ADMIN_KEY')
const reportPath = required('LIFECYCLE_E2E_REPORT_PATH')
const sql = postgres(databaseUrl.toString(), { max: 2 })
const ownerKey = `sk-sim-fixture-${generateId()}`
const ownerId = generateId()
const departingId = generateId()
const workspaceId = generateId()
const projectId = generateId()
const cookies = new Map<string, string>()
const checks: { name: string; status: string; durationMs: number; error?: string }[] = []
const requests: { method: string; path: string; status: number }[] = []
const startedAt = new Date().toISOString()
let fileId = ''
let implicitFileId = ''
let folderId = ''
let tableId = ''
let kbId = ''
const documentId = generateId()

function record(value: unknown): Record<string, unknown> {
  assert(isRecordLike(value), 'Expected an object')
  return value
}
function id(value: unknown): string {
  assert.equal(typeof value, 'string')
  return value as string
}
async function request(
  userId: string,
  path: string,
  method = 'GET',
  body?: unknown,
  expected = 200
) {
  const response = await fetch(new URL(path, baseUrl), {
    method,
    headers: {
      Cookie: `better-auth.session_token=${cookies.get(userId) ?? ''}`,
      Origin: baseUrl.origin,
      'Content-Type': 'application/json',
      ...(path.startsWith('/api/v2/') ? { 'X-API-Key': ownerKey } : {}),
      ...(path.startsWith('/api/v1/admin/') ? { 'x-admin-key': adminKey } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
    redirect: 'error',
  })
  requests.push({ method, path, status: response.status })
  const text = await response.text()
  assert.equal(
    response.status,
    expected,
    `${method} ${path}: ${response.status} ${truncate(text, 500)}`
  )
  return text ? record(JSON.parse(text)) : {}
}
async function readVersionBytes(version: number, expected: string, targetFileId = fileId) {
  const path = `/api/v2/files/${targetFileId}/versions/${version}/content?workspaceId=${workspaceId}`
  const response = await fetch(new URL(path, baseUrl), {
    headers: { 'X-API-Key': ownerKey },
    signal: AbortSignal.timeout(120_000),
  })
  requests.push({ method: 'GET', path, status: response.status })
  assert.equal(response.status, 200, await response.clone().text())
  assert.equal(await response.text(), expected)
}

async function check(name: string, run: () => Promise<void>) {
  const start = performance.now()
  try {
    await run()
    checks.push({ name, status: 'passed', durationMs: performance.now() - start })
    logger.info(name)
  } catch (error) {
    checks.push({
      name,
      status: 'failed',
      durationMs: performance.now() - start,
      error: getErrorMessage(error),
    })
    throw error
  }
}

try {
  for (const userId of [ownerId, departingId]) {
    const now = new Date()
    const token = generateShortId()
    await sql`INSERT INTO "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
      VALUES (${userId}, 'Lifecycle E2E', ${`${userId}@example.test`}, ${`${userId}@example.test`}, true, ${now}, ${now})`
    await sql`INSERT INTO user_stats (id, user_id) VALUES (${generateId()}, ${userId})`
    await sql`INSERT INTO session (id, token, user_id, expires_at, created_at, updated_at)
      VALUES (${generateId()}, ${token}, ${userId}, ${new Date(Date.now() + 86_400_000)}, ${now}, ${now})`
    cookies.set(userId, encodeURIComponent(`${token}.${await makeSignature(token, authSecret)}`))
  }
  await sql`INSERT INTO api_key (id, user_id, name, key, key_hash, type) VALUES (${generateId()}, ${ownerId}, 'Lifecycle fixture', ${ownerKey}, ${sha256Hex(ownerKey)}, 'personal')`
  await sql.begin(async (tx) => {
    await tx`INSERT INTO project (id,name,owner_id) VALUES (${projectId},'Lifecycle HTTP fixture',${ownerId})`
    await tx`INSERT INTO workspace (id, name, owner_id, billed_account_user_id, project_id)
      VALUES (${workspaceId}, 'Lifecycle HTTP fixture', ${ownerId}, ${ownerId}, ${projectId})`
  })
  for (const userId of [ownerId, departingId]) {
    await sql`INSERT INTO permissions (id, user_id, entity_type, entity_id, permission_type)
      VALUES (${generateId()}, ${userId}, 'workspace', ${workspaceId}, 'admin')`
  }
  await check('Create shared roots and children through HTTP', async () => {
    folderId = id(
      record(
        (
          await request(departingId, `/api/workspaces/${workspaceId}/files/folders`, 'POST', {
            name: 'Retained folder',
          })
        ).folder
      ).id
    )
    tableId = id(
      record(
        record(
          (
            await request(departingId, '/api/table', 'POST', {
              workspaceId,
              name: 'Retained_table',
              schema: { columns: [{ name: 'value', type: 'string' }] },
            })
          ).data
        ).table
      ).id
    )
    await request(departingId, `/api/table/${tableId}/rows`, 'POST', {
      workspaceId,
      data: { value: 'survives' },
    })
    kbId = id(
      record(
        (
          await request(departingId, '/api/knowledge', 'POST', {
            workspaceId,
            name: 'Retained knowledge',
          })
        ).data
      ).id
    )
    await sql`INSERT INTO document (id, knowledge_base_id, filename, file_url, file_size, mime_type, uploaded_by)
      VALUES (${documentId}, ${kbId}, 'fixture.txt', 'data:text/plain,survives', 8, 'text/plain', ${departingId})`
    fileId = id(
      record(
        (
          await request(
            departingId,
            `/api/workspaces/${workspaceId}/files`,
            'POST',
            { name: 'retained.txt', folderId, content: 'version one' },
            201
          )
        ).file
      ).id
    )
    await request(departingId, `/api/workspaces/${workspaceId}/files/${fileId}/content`, 'PUT', {
      content: 'version two',
    })
  })
  implicitFileId = id(
    record(
      (
        await request(
          departingId,
          `/api/workspaces/${workspaceId}/files`,
          'POST',
          {
            name: 'implicit-upload.txt',
            folderId,
            content: 'original upload',
          },
          201
        )
      ).file
    ).id
  )
  const [implicitBefore] =
    await sql`SELECT key, size_bytes, content_updated_at, uploaded_at, secret_provenance_version FROM workspace_files WHERE id = ${implicitFileId}`
  assert.equal(
    (await sql`SELECT id FROM workspace_file_version WHERE file_id = ${implicitFileId}`).length,
    0
  )
  const beforeStorage =
    await sql`SELECT billed_account_user_id, storage_used_bytes FROM workspace WHERE id = ${workspaceId}`
  const versionsBefore =
    await sql`SELECT id, author_user_ids FROM workspace_file_version WHERE file_id = ${fileId} ORDER BY version`
  await check(
    'Both admin removal endpoints reject an owner transfer to a payer without existing access',
    async () => {
      await sql`UPDATE workspace SET owner_id = ${departingId} WHERE id = ${workspaceId}`
      await sql`DELETE FROM permissions WHERE entity_id = ${workspaceId} AND user_id = ${ownerId}`
      const [grant] =
        await sql`SELECT id FROM permissions WHERE entity_id = ${workspaceId} AND user_id = ${departingId}`
      for (const path of [
        `/api/v1/admin/workspaces/${workspaceId}/members?userId=${departingId}`,
        `/api/v1/admin/workspaces/${workspaceId}/members/${grant.id}`,
      ]) {
        await request(ownerId, path, 'DELETE', undefined, 400)
        assert.equal(
          (await sql`SELECT owner_id FROM workspace WHERE id = ${workspaceId}`)[0].owner_id,
          departingId
        )
        assert.equal(
          (
            await sql`SELECT id FROM permissions WHERE entity_id = ${workspaceId} AND user_id = ${ownerId}`
          ).length,
          0
        )
        assert.equal(
          (await sql`SELECT user_id FROM workspace_files WHERE id = ${fileId}`)[0].user_id,
          departingId
        )
        assert.equal((await sql`SELECT id FROM permissions WHERE id = ${grant.id}`).length, 1)
      }
      await sql`UPDATE workspace SET owner_id = ${ownerId} WHERE id = ${workspaceId}`
      await sql`INSERT INTO permissions (id, user_id, entity_type, entity_id, permission_type) VALUES (${generateId()}, ${ownerId}, 'workspace', ${workspaceId}, 'admin')`
    }
  )
  await check(
    'A stale membership-ID removal preserves a replacement grant and creator references',
    async () => {
      const [original] =
        await sql`SELECT id FROM permissions WHERE entity_id = ${workspaceId} AND user_id = ${departingId}`
      const replacementId = generateId()
      let pending: Promise<{ error: unknown } | null> | undefined
      try {
        await sql.begin(async (tx) => {
          const [connection] = await tx`SELECT pg_backend_pid() AS pid`
          await tx`SELECT id FROM workspace WHERE id = ${workspaceId} FOR NO KEY UPDATE`
          pending = request(
            ownerId,
            `/api/v1/admin/workspaces/${workspaceId}/members/${original.id}`,
            'DELETE',
            undefined,
            404
          ).then(
            () => null,
            (error: unknown) => ({ error })
          )
          const deadline = Date.now() + 10_000
          let waiting = false
          while (Date.now() < deadline) {
            const blocked = await tx`SELECT pid FROM pg_stat_activity
            WHERE datname = current_database() AND ${connection.pid} = ANY(pg_blocking_pids(pid))`
            if (blocked.length) {
              waiting = true
              break
            }
            await sleep(25)
          }
          assert(waiting, 'Removal must reach the workspace lock after reading the original grant')
          await tx`DELETE FROM permissions WHERE id = ${original.id}`
          await tx`INSERT INTO permissions (id, user_id, entity_type, entity_id, permission_type)
          VALUES (${replacementId}, ${departingId}, 'workspace', ${workspaceId}, 'admin')`
        })
        const outcome = await pending
        assert.deepEqual(
          {
            grants: Array.from(
              await sql`SELECT id FROM permissions WHERE entity_id = ${workspaceId} AND user_id = ${departingId}`,
              (row) => ({ id: row.id })
            ),
            creator: (await sql`SELECT user_id FROM workspace_files WHERE id = ${fileId}`)[0]
              .user_id,
          },
          { grants: [{ id: replacementId }], creator: departingId }
        )
        if (outcome) throw outcome.error
        await request(departingId, `/api/workspaces/${workspaceId}/files/${fileId}`)
      } finally {
        await pending
      }
    }
  )
  await check('Remove member atomically and deny subsequent read and create requests', async () => {
    await request(ownerId, `/api/workspaces/members/${departingId}`, 'DELETE', { workspaceId })
    assert.equal(
      (await sql`SELECT created_by FROM user_table_definitions WHERE id = ${tableId}`)[0]
        .created_by,
      ownerId
    )
    assert.equal(
      (await sql`SELECT user_id FROM knowledge_base WHERE id = ${kbId}`)[0].user_id,
      ownerId
    )
    assert.equal(
      (await sql`SELECT user_id FROM workspace_files WHERE id = ${fileId}`)[0].user_id,
      ownerId
    )
    for (const path of [
      `/api/table/${tableId}?workspaceId=${workspaceId}`,
      `/api/knowledge/${kbId}`,
      `/api/workspaces/${workspaceId}/files/${fileId}`,
    ]) {
      await request(departingId, path, 'GET', undefined, 404)
    }
    await request(
      departingId,
      '/api/table',
      'POST',
      { workspaceId, name: 'Denied', schema: { columns: [{ name: 'value', type: 'string' }] } },
      403
    )
  })
  await check(
    'Membership removal preserves implicit upload authorship before and after a survivor write',
    async () => {
      const path = `/api/v2/files/${implicitFileId}/versions?workspaceId=${workspaceId}&sortOrder=asc`
      const history = v2ListFileVersionsContract.response.schema.parse(await request(ownerId, path))
      assert.deepEqual(
        history.data.map((version) => [
          version.version,
          version.source,
          version.authors.map((author) => author.id),
        ]),
        [[1, 'upload', [departingId]]]
      )
      const [implicitAfter] =
        await sql`SELECT key, size_bytes, content_updated_at, uploaded_at, secret_provenance_version FROM workspace_files WHERE id = ${implicitFileId}`
      assert.deepEqual(implicitAfter, implicitBefore)
      assert.equal(
        (await sql`SELECT user_id FROM workspace_files WHERE id = ${implicitFileId}`)[0].user_id,
        ownerId
      )
      assert.deepEqual(
        await sql`SELECT billed_account_user_id, storage_used_bytes FROM workspace WHERE id = ${workspaceId}`,
        beforeStorage
      )
      await readVersionBytes(1, 'original upload', implicitFileId)
      await request(
        ownerId,
        `/api/workspaces/${workspaceId}/files/${implicitFileId}/content`,
        'PUT',
        { content: 'survivor writes' }
      )
      const afterWrite = v2ListFileVersionsContract.response.schema.parse(
        await request(ownerId, path)
      )
      assert.deepEqual(
        afterWrite.data.map((version) => [
          version.version,
          version.authors.map((author) => author.id),
        ]),
        [
          [1, [departingId]],
          [2, [ownerId]],
        ]
      )
      await readVersionBytes(1, 'original upload', implicitFileId)
      await readVersionBytes(2, 'survivor writes', implicitFileId)
    }
  )
  await check(
    'Deletion preview reports stranded shared resources and clears after access is restored',
    async () => {
      await sql`UPDATE knowledge_base SET user_id = ${departingId} WHERE id = ${kbId}`
      const [grant] =
        await sql`DELETE FROM permissions WHERE entity_id = ${workspaceId} AND user_id = ${ownerId} RETURNING id`
      try {
        const preview = getAccountDeletionPlanContract.response.schema.parse(
          await request(departingId, '/api/users/me/deletion')
        )
        assert(
          preview.plan.blockers.some((blocker) =>
            blocker.message.includes('active billing account')
          )
        )
        await request(
          departingId,
          '/api/users/me/deletion',
          'POST',
          { confirmEmail: `${departingId}@example.test` },
          409
        )
        assert.equal(
          (await sql`SELECT user_id FROM knowledge_base WHERE id = ${kbId}`)[0].user_id,
          departingId
        )
        assert.equal((await sql`SELECT id FROM "user" WHERE id = ${departingId}`).length, 1)
      } finally {
        await sql`INSERT INTO permissions (id, user_id, entity_type, entity_id, permission_type) VALUES (${grant.id}, ${ownerId}, 'workspace', ${workspaceId}, 'admin')`
      }
      const restored = getAccountDeletionPlanContract.response.schema.parse(
        await request(departingId, '/api/users/me/deletion')
      )
      assert.deepEqual(restored.plan.blockers, [])
    }
  )
  await check(
    'An in-flight account reference refuses erasure atomically with HTTP 409',
    async () => {
      await sql.begin(async (tx) => {
        await tx`SELECT id FROM "user" WHERE id = ${departingId} FOR KEY SHARE`
        const response = await request(
          departingId,
          '/api/users/me/deletion',
          'POST',
          {
            confirmEmail: `${departingId}@example.test`,
          },
          409
        )
        assert.match(String(response.error), /in use/)
        assert.equal((await tx`SELECT id FROM "user" WHERE id = ${departingId}`).length, 1)
        assert.equal((await tx`SELECT id FROM workspace WHERE id = ${workspaceId}`).length, 1)
        assert.deepEqual(
          await tx`SELECT id, author_user_ids FROM workspace_file_version WHERE file_id = ${fileId} ORDER BY version`,
          versionsBefore
        )
      })
    }
  )
  await check('Delete departed account through authenticated HTTP', async () => {
    await request(departingId, '/api/users/me/deletion', 'POST', {
      confirmEmail: `${departingId}@example.test`,
    })
    assert.equal((await sql`SELECT id FROM "user" WHERE id = ${departingId}`).length, 0)
  })
  await check('Survivor reads existing non-null contracts and edits all shared roots', async () => {
    const table = getTableContract.response.schema.parse(
      await request(ownerId, `/api/table/${tableId}?workspaceId=${workspaceId}`)
    )
    assert.equal(table.data.table.createdBy, ownerId)
    const kb = getKnowledgeBaseContract.response.schema.parse(
      await request(ownerId, `/api/knowledge/${kbId}`)
    )
    assert.equal(kb.data.userId, ownerId)
    const file = readWorkspaceFileContract.response.schema.parse(
      await request(ownerId, `/api/workspaces/${workspaceId}/files/${fileId}`)
    )
    assert.equal(file.file.uploadedBy, ownerId)
    await readVersionBytes(1, 'version one')
    await readVersionBytes(2, 'version two')
    await request(ownerId, `/api/table/${tableId}`, 'PATCH', {
      workspaceId,
      name: 'Retained_table_edited',
    })
    const rows = await request(ownerId, `/api/table/${tableId}/rows?workspaceId=${workspaceId}`)
    const retainedRows = record(rows.data).rows
    assert(Array.isArray(retainedRows))
    assert.deepEqual(record(retainedRows[0]).data, { value: 'survives' })
    await request(ownerId, `/api/knowledge/${kbId}`, 'PUT', { name: 'Retained knowledge edited' })
    await request(ownerId, `/api/workspaces/${workspaceId}/files/folders/${folderId}`, 'PATCH', {
      name: 'Retained folder edited',
    })
    await request(ownerId, `/api/workspaces/${workspaceId}/files/${fileId}`, 'PATCH', {
      name: 'retained-edited.txt',
    })
    assert.deepEqual(
      await sql`SELECT billed_account_user_id, storage_used_bytes FROM workspace WHERE id = ${workspaceId}`,
      beforeStorage
    )
    assert.deepEqual(
      await sql`SELECT id, author_user_ids FROM workspace_file_version WHERE file_id = ${fileId} ORDER BY version`,
      versionsBefore
    )
    assert.equal((await sql`SELECT id FROM document WHERE id = ${documentId}`).length, 1)
    await request(ownerId, `/api/workspaces/${workspaceId}/files/${fileId}/content`, 'PUT', {
      content: 'survivor version',
    })
  })
} catch (error) {
  logger.error('Lifecycle E2E failed', { error })
  process.exitCode = 1
} finally {
  try {
    for (const cleanupFileId of [fileId, implicitFileId].filter(Boolean)) {
      const versions =
        await sql`SELECT version FROM workspace_file_version WHERE file_id = ${cleanupFileId} ORDER BY version`
      for (const version of versions.slice(0, -1)) {
        const path = `/api/v2/files/${cleanupFileId}/versions/${version.version}?workspaceId=${workspaceId}`
        const response = await fetch(new URL(path, baseUrl), {
          method: 'DELETE',
          headers: { 'X-API-Key': ownerKey },
          signal: AbortSignal.timeout(120_000),
        })
        assert.equal(response.status, 200, await response.text())
      }
    }
  } catch (error) {
    checks.push({
      name: 'Stored-object cleanup',
      status: 'failed',
      durationMs: 0,
      error: getErrorMessage(error),
    })
    process.exitCode = 1
  } finally {
    try {
      await sql.begin(async (tx) => {
        /**
         * Deleting the workspace cascades its file rows away, which would orphan their stored
         * objects; queue their deletion in the same transaction, as the app does when it
         * releases a file's bytes.
         */
        const storedKeys = await tx`
          SELECT key FROM workspace_files
          WHERE workspace_id = ${workspaceId} AND context = 'workspace'
          UNION
          SELECT v.key FROM workspace_file_version v
            JOIN workspace_files f ON f.id = v.file_id
          WHERE f.workspace_id = ${workspaceId} AND f.context = 'workspace'`
        for (const { key } of storedKeys) {
          await tx`
            INSERT INTO outbox_event (id, event_type, payload)
            VALUES (${generateId()}, ${WORKSPACE_FILE_STORAGE_CLEANUP_OUTBOX_EVENT},
              ${tx.json({ key, context: 'workspace' })})`
        }
        await tx`DELETE FROM workspace WHERE id = ${workspaceId}`
        await tx`DELETE FROM project WHERE id = ${projectId}`
      })
      await sql`DELETE FROM "user" WHERE id IN (${ownerId}, ${departingId})`
    } finally {
      await sql.end()
      const untrackedHashes: Record<string, string> = {}
      for (const path of execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {
        encoding: 'utf8',
      })
        .trim()
        .split('\n')
        .filter(Boolean)) {
        untrackedHashes[path] = sha256Hex(await readFile(path))
      }
      await writeFile(
        reportPath,
        JSON.stringify(
          {
            startedAt,
            finishedAt: new Date().toISOString(),
            sourceSha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
            trackedDiffSha256: sha256Hex(
              execFileSync('git', ['diff', 'HEAD'], { maxBuffer: 64 * 1024 * 1024 })
            ),
            untrackedHashes,
            checks,
            requests,
          },
          null,
          2
        )
      )
    }
  }
}
