import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProjectArchiveRepair } from '@sim/db/maintenance/project-backfill'
import { ensureProjectArchiveRepairJournal } from '@sim/db/maintenance/project-repairs'
import { describe, expect, it } from 'vitest'
import {
  client,
  directory,
  environment,
  execute,
  run,
  useRepairFixture,
} from '@/lib/projects/__integration__/backfill-repair.test-helpers'

describe('Operator archive repair against the full compatible schema', () => {
  useRepairFixture()

  it('finishes the real migration entrypoint with exact reviewed grouping and retries deployment without the private file', async () => {
    const artifacts = {
      manifest: join(directory, 'entrypoint-manifest.json'),
      report: join(directory, 'entrypoint-report.json'),
    }
    await client`INSERT INTO "user" (id,name,email,email_verified,created_at,updated_at)
      VALUES ('entry-owner','Owner','entry@fixture.test',true,now(),now())`
    await client`INSERT INTO project (id,name,owner_id) VALUES ('entry-project','Keep shared context','entry-owner')`
    await client`INSERT INTO workspace (id,name,owner_id,billed_account_user_id,project_id)
      VALUES ('entry-a','A','entry-owner','entry-owner','entry-project'),('entry-b','B','entry-owner','entry-owner','entry-project')`
    /** A finished archive repair, which the migration must accept and leave alone. */
    await client`INSERT INTO "user" (id,name,email,email_verified,created_at,updated_at)
      VALUES ('repaired-owner','Owner','repaired@fixture.test',true,now(),now())`
    await client`INSERT INTO project (id,name,owner_id,archived_at) VALUES ('repaired-project','Repaired','repaired-owner','2026-05-01')`
    await client`INSERT INTO workspace (id,name,owner_id,billed_account_user_id,project_id,archived_at)
      VALUES ('repaired-env','Repaired','repaired-owner','repaired-owner','repaired-project','2026-05-01')`
    await client`INSERT INTO workflow (id,name,user_id,workspace_id,last_synced,created_at,updated_at,archived_at)
      VALUES ('repaired-flow','Flow','repaired-owner','repaired-env',now(),now(),now(),'2026-05-01')`
    const repair: ProjectArchiveRepair = {
      workspaceId: 'repaired-env',
      archivedAt: '2026-05-01 00:00:00',
      workflowIds: ['repaired-flow'],
    }
    await ensureProjectArchiveRepairJournal(client)
    await client`INSERT INTO project_backfill_archive_repairs (workspace_id,repair,completed_at)
      VALUES (${repair.workspaceId},${JSON.stringify(repair)}::text::jsonb,now())`
    await expect(run('plan', artifacts)).rejects.toMatchObject({ code: 2 })
    const migrate = (reviewPath?: string) =>
      execute('bun', ['--no-env-file', 'scripts/migrate.ts'], {
        cwd: new URL('../../../../../packages/db/', import.meta.url),
        env: { ...environment, PROJECT_BACKFILL_REVIEW_PATH: reviewPath },
        timeout: 120000,
      })
    await expect(migrate()).rejects.toMatchObject({ code: 1 })
    const reviewed = JSON.parse(await readFile(artifacts.manifest, 'utf8'))
    reviewed.groupings[0].decision = 'retain'
    await writeFile(artifacts.manifest, JSON.stringify(reviewed))
    await client`UPDATE workspace SET archived_at='2026-05-01' WHERE id='entry-b'`
    await expect(migrate(artifacts.manifest)).rejects.toMatchObject({ code: 1 })
    expect(
      await client`SELECT name FROM script_migrations WHERE name='0032_project_membership'`
    ).toHaveLength(0)
    expect(
      await client`SELECT to_regclass('public.project_workspace') IS NOT NULL AS present`
    ).toEqual([{ present: true }])
    await client`UPDATE workspace SET archived_at=NULL WHERE id='entry-b'`
    await migrate(artifacts.manifest)
    expect(
      await client`SELECT name FROM script_migrations WHERE name='0032_project_membership'`
    ).toHaveLength(1)
    expect(await client`SELECT to_regclass('public.project_workspace') AS connector`).toEqual([
      { connector: null },
    ])
    expect(
      await client`SELECT id,project_id FROM workspace WHERE owner_id='entry-owner' ORDER BY id`
    ).toEqual([
      { id: 'entry-a', project_id: 'entry-project' },
      { id: 'entry-b', project_id: 'entry-project' },
    ])
    expect(
      await client`SELECT project_id,archived_at::text FROM workspace WHERE id='repaired-env'`
    ).toEqual([{ project_id: 'repaired-project', archived_at: '2026-05-01 00:00:00' }])
    expect(await client`SELECT archived_at::text FROM workflow WHERE id='repaired-flow'`).toEqual([
      { archived_at: '2026-05-01 00:00:00' },
    ])
    await rm(artifacts.manifest)
    await migrate()
  }, 120000)
})
