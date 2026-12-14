import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { generateId } from '@sim/utils/id'
import postgres from 'postgres'
import { describe, expect, it } from 'vitest'
import {
  client,
  directory,
  environment,
  execute,
  run,
  url,
  useRepairFixture,
} from '@/lib/projects/__integration__/backfill-repair.test-helpers'

describe('Operator archive repair against the full compatible schema', () => {
  useRepairFixture()

  it.each(['column', 'mixed'] as const)(
    'repairs an explicitly reviewed detached family with %s membership and replays a lost report',
    async (membership) => {
      const artifacts = {
        manifest: join(directory, `detach-${membership}-manifest.json`),
        report: join(directory, `detach-${membership}-report.json`),
      }
      try {
        await client`INSERT INTO "user" (id,name,email,email_verified,created_at,updated_at)
        VALUES ('detach-owner','Owner','detach@fixture.test',true,now(),now())`
        await client`INSERT INTO project (id,name,owner_id) VALUES ('detach-project','Keep context','detach-owner')`
        await client`INSERT INTO workspace (id,name,owner_id,billed_account_user_id,project_id)
        VALUES ('retained-root','Retained','detach-owner','detach-owner','detach-project'),
          ('detached-root','Detached','detach-owner','detach-owner','detach-project')`
        await client`INSERT INTO workspace (id,name,owner_id,billed_account_user_id,project_id,forked_from_workspace_id)
        VALUES ('detached-child','Child','detach-owner','detach-owner','detach-project','detached-root')`
        if (membership === 'mixed') {
          await client`INSERT INTO project_workspace (project_id,workspace_id)
          VALUES ('detach-project','retained-root'),('detach-project','detached-child')`
          await client`UPDATE workspace SET project_id=NULL WHERE id IN ('retained-root','detached-child')`
        }
        await expect(run('plan', artifacts)).rejects.toMatchObject({ code: 2 })
        const plan = JSON.parse(await readFile(artifacts.manifest, 'utf8'))
        plan.groupings[0].decision = 'detach'
        plan.groupings[0].detachRootId = 'detached-root'
        await writeFile(artifacts.manifest, JSON.stringify(plan))
        const before =
          await client`SELECT id,owner_id,organization_id,archived_at,forked_from_workspace_id FROM workspace ORDER BY id`
        const holder = postgres(url.toString(), { max: 1 })
        try {
          await holder.begin(async (tx) => {
            await tx`SELECT pg_advisory_xact_lock(hashtextextended('project:detach-project',0))`
            await expect(run('repair', artifacts)).rejects.toMatchObject({ code: 2 })
            expect(await client`SELECT id FROM project WHERE owner_id='detach-owner'`).toHaveLength(
              1
            )
          })
          if (membership === 'mixed') {
            await client`INSERT INTO project (id,name,owner_id) VALUES ('changed-project','Changed','detach-owner')`
            await holder.begin(async (tx) => {
              await tx`UPDATE project_workspace SET project_id='changed-project' WHERE workspace_id='retained-root'`
              await expect(run('repair', artifacts)).rejects.toMatchObject({ code: 2 })
              expect(
                await client`SELECT project_id FROM workspace WHERE id='retained-root'`
              ).toEqual([{ project_id: null }])
              expect(
                await client`SELECT id FROM project WHERE id=${plan.groupings[0].destinationProjectId}`
              ).toHaveLength(0)
            })
            await expect(run('repair', artifacts)).rejects.toMatchObject({ code: 1 })
            expect(await client`SELECT project_id FROM workspace WHERE id='retained-root'`).toEqual(
              [{ project_id: null }]
            )
            await client`UPDATE project_workspace SET project_id='detach-project' WHERE workspace_id='retained-root'`
            await client`DELETE FROM project WHERE id='changed-project'`
          }
        } finally {
          await holder.end()
        }
        await client`UPDATE workspace SET archived_at='2026-05-01' WHERE id='detached-child'`
        await expect(run('repair', artifacts)).rejects.toMatchObject({ code: 1 })
        expect(await client`SELECT id FROM project WHERE owner_id='detach-owner'`).toHaveLength(1)
        await client`UPDATE workspace SET archived_at=NULL WHERE id='detached-child'`
        await expect(run('repair', artifacts)).rejects.toMatchObject({ code: 2 })
        const destination = plan.groupings[0].destinationProjectId
        expect(
          await client`SELECT id FROM workspace WHERE project_id = ${destination} ORDER BY id`
        ).toEqual([{ id: 'detached-child' }, { id: 'detached-root' }])
        expect(await client`SELECT id,name FROM project WHERE id = 'detach-project'`).toEqual([
          { id: 'detach-project', name: 'Keep context' },
        ])
        expect(
          await client`SELECT id,owner_id,organization_id,archived_at,forked_from_workspace_id FROM workspace ORDER BY id`
        ).toEqual(before)
        await rm(artifacts.report)
        await expect(run('repair', artifacts)).rejects.toMatchObject({ code: 2 })
        expect(await client`SELECT id FROM project WHERE owner_id = 'detach-owner'`).toHaveLength(2)
      } finally {
        await client`DELETE FROM workspace WHERE owner_id = 'detach-owner'`
        await client`DELETE FROM project WHERE owner_id = 'detach-owner'`
        await client`DELETE FROM "user" WHERE id = 'detach-owner'`
      }
    },
    60000
  )

  it('keeps a Project active when another active environment still uses legacy membership', async () => {
    const artifacts = {
      manifest: join(directory, 'legacy-active-manifest.json'),
      report: join(directory, 'legacy-active-report.json'),
    }
    try {
      await client`INSERT INTO "user" (id,name,email,email_verified,created_at,updated_at)
        VALUES ('legacy-owner','Owner','legacy@fixture.test',true,now(),now())`
      await client`INSERT INTO project (id,name,owner_id) VALUES ('legacy-project','Project','legacy-owner')`
      await client`INSERT INTO workspace (id,name,owner_id,billed_account_user_id,project_id,archived_at)
        VALUES ('legacy-archive','Archived','legacy-owner','legacy-owner','legacy-project','2026-05-01'),
          ('legacy-live','Live','legacy-owner','legacy-owner',NULL,NULL)`
      await client`INSERT INTO project_workspace (project_id,workspace_id) VALUES ('legacy-project','legacy-live'),('legacy-project','legacy-archive')`
      await client`INSERT INTO workflow (id,name,user_id,workspace_id,last_synced,created_at,updated_at)
        VALUES ('legacy-flow','Flow','legacy-owner','legacy-archive',now(),now(),now())`
      await run('plan', artifacts)
      await expect(run('repair', artifacts)).rejects.toMatchObject({ code: 2 })
      expect(await client`SELECT archived_at FROM project WHERE id='legacy-project'`).toEqual([
        { archived_at: null },
      ])
    } finally {
      await client`DELETE FROM workspace WHERE owner_id='legacy-owner'`
      await client`DELETE FROM project WHERE id='legacy-project'`
      await client`DELETE FROM "user" WHERE id='legacy-owner'`
    }
  }, 60000)

  it('notifies healthy local MCP subscribers and completes cleanup after another subscriber throws', async () => {
    const serverId = generateId()
    try {
      await client`INSERT INTO "user" (id,name,email,email_verified,created_at,updated_at)
        VALUES ('local-owner','Owner','local@fixture.test',true,now(),now())`
      await client`INSERT INTO project (id,name,owner_id) VALUES ('local-project','Project','local-owner')`
      await client`INSERT INTO workspace (id,name,owner_id,billed_account_user_id,project_id,archived_at)
        VALUES ('local-env','Archived','local-owner','local-owner','local-project','2026-05-01')`
      await client`INSERT INTO workflow (id,name,user_id,workspace_id,last_synced,created_at,updated_at)
        VALUES ('local-flow','Flow','local-owner','local-env',now(),now(),now())`
      await client`INSERT INTO workflow_mcp_server (id,workspace_id,created_by,name,is_public)
        VALUES (${serverId},'local-env','local-owner','Server',true)`
      await client`INSERT INTO workflow_mcp_tool (id,server_id,workflow_id,tool_name)
        VALUES ('local-tool',${serverId},'local-flow','fixture')`
      await execute(
        'bun',
        [
          '--no-env-file',
          '-e',
          `
        import { repairArchivedProjectEnvironment } from '@/lib/projects/backfill-repair';
        import { mcpPubSub } from '@/lib/mcp/pubsub';
        import { db, dbReplica } from '@sim/db';
        import assert from 'node:assert/strict';
        import postgres from 'postgres';
        import { sleep } from '@sim/utils/helpers';
        const client = postgres(process.env.MIGRATION_DATABASE_URL, {max:1});
        const unsubscribe = mcpPubSub.onWorkflowToolsChanged(() => { throw new Error('fixture subscriber failed'); });
        const received = [];
        const unsubscribeHealthy = mcpPubSub.onWorkflowToolsChanged((event) => received.push(event));
        const notified = () => received.some((event) => event.serverId === '${serverId}' && event.workspaceId === 'local-env');
        try {
          await mcpPubSub.ready();
          await repairArchivedProjectEnvironment(client, {workspaceId:'local-env', archivedAt:'2026-05-01 00:00:00', workflowIds:['local-flow']}, 'local-subscriber');
          const deadline = Date.now() + 10000;
          while (!notified() && Date.now() < deadline) await sleep(25);
          assert.ok(notified(), 'Healthy subscriber missed the archive notification');
        } finally {
          unsubscribe(); unsubscribeHealthy(); mcpPubSub.dispose(); await client.end();
          await Promise.all([...new Set([db.$client,dbReplica.$client])].map(client=>client.end()));
        }
      `,
        ],
        {
          cwd: new URL('../../../', import.meta.url),
          env: environment,
          timeout: 45000,
        }
      )
      expect(
        await client`SELECT completed_at IS NOT NULL AS complete FROM public.project_backfill_archive_repairs WHERE workspace_id = 'local-env'`
      ).toEqual([{ complete: true }])
    } finally {
      await client`DELETE FROM workspace WHERE id = 'local-env'`
      await client`DELETE FROM project WHERE id = 'local-project'`
      await client`DELETE FROM "user" WHERE id = 'local-owner'`
    }
  }, 60000)
})
