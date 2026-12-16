import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  cache,
  cacheKey,
  client,
  directory,
  environment,
  execute,
  mcpServerId,
  published,
  releaseNotifications,
  report,
  run,
  tailNotified,
  useRepairFixture,
} from '@/lib/projects/__integration__/backfill-repair.test-helpers'

describe('Operator archive repair against the full compatible schema', () => {
  useRepairFixture()

  it('commits the complete cascade, reports external failure and resumes cleanup from its original manifest', async () => {
    await client`INSERT INTO "user" (id,name,email,email_verified,created_at,updated_at) VALUES ('owner','Owner','repair@fixture.test',true,now(),now())`
    await client`INSERT INTO workspace (id,name,owner_id,billed_account_user_id,archived_at) VALUES ('env','Archived','owner','owner','2026-05-01')`
    await client`INSERT INTO workflow (id,name,user_id,workspace_id,last_synced,created_at,updated_at,is_deployed,is_public_api)
      VALUES ('flow','Flow','owner','env',now(),now(),now(),true,true)`
    await client`INSERT INTO workflow (id,name,user_id,workspace_id,last_synced,created_at,updated_at)
      SELECT 'slow-' || n,'Slow notification ' || n,'owner','env',now(),now(),now() FROM generate_series(1,7) n
      UNION ALL SELECT 'tail','Last notification','owner','env',now(),now(),now()`
    await client`INSERT INTO workflow_schedule (id,workflow_id,trigger_type,status,next_run_at,last_queued_at) VALUES ('schedule','flow','schedule','active',now(),now())`
    await client`INSERT INTO webhook (id,workflow_id,provider,path,provider_config) VALUES ('hook','flow','gitlab','fixture-hook','{}')`
    await client`INSERT INTO chat (id,workflow_id,user_id,identifier,title) VALUES ('chat','flow','owner','repair-chat','Chat')`
    await client`INSERT INTO workflow_deployment_version (id,workflow_id,version,state,is_active) VALUES ('deployment','flow',1,'{}',true)`
    await client`INSERT INTO workflow_mcp_server (id,workspace_id,created_by,name,is_public) VALUES (${mcpServerId},'env','owner','Server',true)`
    await client`INSERT INTO workflow_mcp_tool (id,server_id,workflow_id,tool_name) VALUES ('tool',${mcpServerId},'flow','fixture')`
    await client`INSERT INTO mcp_servers (id,workspace_id,created_by,name,transport) VALUES (${mcpServerId},'env','owner','Cached server','streamable-http')`
    await cache.set(cacheKey, JSON.stringify({ tools: [], expiry: Date.now() + 60000 }), 'EX', 60)
    await run('plan')
    const repair = run('repair').then(
      () => null,
      (error: unknown) => error
    )
    try {
      await expect.poll(() => tailNotified, { timeout: 10000 }).toBe(true)
      expect(JSON.parse(await readFile(report, 'utf8')).status).toBe('running')
    } finally {
      releaseNotifications.resolve()
      await repair
    }
    expect(await repair).toMatchObject({ code: 1 })
    expect(await cache.get(cacheKey)).toBeNull()
    await expect
      .poll(() => published, { timeout: 2000 })
      .toContainEqual({ serverId: mcpServerId, workspaceId: 'env' })
    expect(JSON.parse(await readFile(report, 'utf8'))).toMatchObject({
      status: 'failed',
      repairsCompleted: [],
    })
    expect(await client`SELECT id FROM workflow`).toHaveLength(9)
    expect(
      await client`SELECT id FROM workflow WHERE archived_at IS DISTINCT FROM '2026-05-01'::timestamp OR is_deployed OR is_public_api`
    ).toHaveLength(0)
    expect(await client`SELECT status,next_run_at,last_queued_at FROM workflow_schedule`).toEqual([
      { status: 'disabled', next_run_at: null, last_queued_at: null },
    ])
    expect(
      await client`SELECT id FROM webhook WHERE archived_at IS NULL OR is_active`
    ).toHaveLength(0)
    expect(await client`SELECT id FROM chat WHERE archived_at IS NULL OR is_active`).toHaveLength(0)
    expect(await client`SELECT id FROM workflow_deployment_version WHERE is_active`).toHaveLength(0)
    expect(await client`SELECT id FROM workflow_mcp_tool WHERE archived_at IS NULL`).toHaveLength(0)
    expect(
      await client`SELECT id FROM workflow_mcp_server WHERE deleted_at IS NULL OR is_public`
    ).toHaveLength(0)
    expect(await client`SELECT id FROM workspace WHERE project_id IS NULL`).toHaveLength(1)
    await expect(run('verify')).rejects.toMatchObject({ code: 2 })
    expect(
      await client`SELECT workspace_id FROM project_backfill_archive_repairs WHERE completed_at IS NULL`
    ).toEqual([{ workspace_id: 'env' }])
    await expect(
      execute(
        'bun',
        [
          '--no-env-file',
          '-e',
          `
      import postgres from 'postgres';
      import { runScriptMigrations, scriptMigrations } from '@sim/db/script-migrations/index';
      const sql = postgres(process.env.MIGRATION_DATABASE_URL, {max:1});
      try { await runScriptMigrations(sql, scriptMigrations.filter((item) => item.name === '0032_project_membership')); }
      finally { await sql.end(); }
    `,
        ],
        {
          cwd: new URL('../../../../../packages/db/', import.meta.url),
          env: environment,
          timeout: 15000,
        }
      )
    ).rejects.toMatchObject({ code: 1 })
    expect(await client`SELECT to_regclass('project_workspace')::text AS connector`).toEqual([
      { connector: 'project_workspace' },
    ])
    /** The fixture's missing provider credentials are remediated without making an external request. */
    await client`UPDATE webhook SET provider = 'generic'`
    await expect(run('repair')).rejects.toMatchObject({ code: 2 })
    expect(JSON.parse(await readFile(report, 'utf8'))).toMatchObject({ repairsCompleted: ['env'] })
    expect(
      await client`SELECT workspace_id FROM project_backfill_archive_repairs WHERE completed_at IS NULL`
    ).toHaveLength(0)
    await run('apply')
    await run('verify')
    expect(await client`SELECT archived_at::text FROM project`).toEqual([
      { archived_at: '2026-05-01 00:00:00' },
    ])
    expect(await client`SELECT project_id FROM workspace`).toEqual(
      await client`SELECT id AS project_id FROM project`
    )
    expect(await client`SELECT project_id FROM project_workspace`).toHaveLength(0)
  }, 120000)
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
    await rm(artifacts.manifest)
    await migrate()
  }, 120000)
})
