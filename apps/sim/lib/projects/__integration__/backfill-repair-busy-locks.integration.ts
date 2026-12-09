import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import postgres from 'postgres'
import { describe, expect, it } from 'vitest'
import {
  client,
  directory,
  run,
  url,
  useRepairFixture,
} from '@/lib/projects/__integration__/backfill-repair.test-helpers'

describe('Operator archive repair against the full compatible schema', () => {
  useRepairFixture()

  it.each(['workspace', 'project', 'row'] as const)(
    'defers a busy %s lock, repairs unrelated environments and resumes without losing progress',
    async (lock) => {
      const ownerId = `owner-${lock}`
      const busyId = `busy-${lock}`
      const freeId = `free-${lock}`
      const projectId = `project-${lock}`
      const artifacts = {
        manifest: join(directory, `${lock}-manifest.json`),
        report: join(directory, `${lock}-report.json`),
      }
      const holder = postgres(url.toString(), { max: 1, onnotice: () => {} })
      try {
        await client`INSERT INTO "user" (id,name,email,email_verified,created_at,updated_at)
          VALUES (${ownerId},'Owner',${`${lock}@fixture.test`},true,now(),now())`
        await client`INSERT INTO project (id,name,owner_id,archived_at)
          VALUES (${projectId},'Stale active Project',${ownerId},NULL)`
        await client`INSERT INTO workspace (id,name,owner_id,billed_account_user_id,project_id,archived_at)
          VALUES (${busyId},'Busy',${ownerId},${ownerId},${projectId},'2026-05-01'),
            (${freeId},'Free',${ownerId},${ownerId},NULL,'2026-05-01')`
        await client`INSERT INTO workflow (id,name,user_id,workspace_id,last_synced,created_at,updated_at)
          VALUES (${busyId},'Busy flow',${ownerId},${busyId},now(),now(),now()),
            (${freeId},'Free flow',${ownerId},${freeId},now(),now(),now())`
        await run('plan', artifacts)
        await holder.begin(async (tx) => {
          if (lock === 'row') await tx`SELECT id FROM workspace WHERE id = ${busyId} FOR SHARE`
          else {
            const key = lock === 'workspace' ? `project-backfill:${busyId}` : `project:${projectId}`
            await tx`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`
          }
          await expect(run('repair', artifacts)).rejects.toMatchObject({ code: 2 })
          expect(
            await client`SELECT workspace_id FROM project_backfill_archive_repairs WHERE workspace_id = ${busyId}`
          ).toHaveLength(0)
          expect(JSON.parse(await readFile(artifacts.report, 'utf8'))).toMatchObject({
            status: 'incomplete',
            repairsCompleted: [freeId],
          })
          expect(await client`SELECT workspace_id FROM workflow WHERE archived_at IS NULL`).toEqual(
            [{ workspace_id: busyId }]
          )
        })
        await expect(run('repair', artifacts)).rejects.toMatchObject({ code: 2 })
        expect(JSON.parse(await readFile(artifacts.report, 'utf8')).repairsCompleted).toEqual(
          expect.arrayContaining([freeId, busyId])
        )
        expect(await client`SELECT archived_at::text FROM project WHERE id = ${projectId}`).toEqual(
          [{ archived_at: '2026-05-01 00:00:00' }]
        )
        await run('apply', artifacts)
        await run('verify', artifacts)
      } finally {
        await holder.end({ timeout: 2 })
        await client`DELETE FROM workspace WHERE owner_id = ${ownerId}`
        await client`DELETE FROM project WHERE owner_id = ${ownerId}`
        await client`DELETE FROM "user" WHERE id = ${ownerId}`
      }
    },
    60000
  )
})
