import {
  assignProjectBackfillBatch,
  discoverProjectBackfill,
  verifyProjectBackfill,
} from '@sim/db/maintenance/project-backfill'
import { enforceProjectMembership } from '@sim/db/maintenance/project-enforcement'
import { archiveProjectRepairWorkflows } from '@sim/db/maintenance/project-repairs'
import {
  applyMigration,
  database,
  migration,
  prepareAndEnforce,
  runRegisteredProjectMigration,
} from '@sim/db/scripts/project-contract.test-helpers'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { getPostgresErrorCode } from '@sim/utils/errors'
import postgres, { type Sql } from 'postgres'
import { describe, expect, it } from 'vitest'

/** Lifecycle-shaped tables for automatic workflow archive repair regression coverage. */
async function archiveRepairFixture(sql: Sql) {
  await sql.unsafe(`
    ALTER TABLE workflow ADD COLUMN updated_at timestamp, ADD COLUMN is_deployed boolean DEFAULT true,
      ADD COLUMN is_public_api boolean DEFAULT true;
    CREATE TABLE workflow_schedule (workflow_id text, archived_at timestamp, updated_at timestamp,
      status text, next_run_at timestamp, last_queued_at timestamp);
    CREATE TABLE webhook (id text, workflow_id text, provider text, provider_config json,
      archived_at timestamp, updated_at timestamp, is_active boolean);
    CREATE TABLE chat (workflow_id text, archived_at timestamp, updated_at timestamp, is_active boolean);
    CREATE TABLE workflow_mcp_tool (workflow_id text, archived_at timestamp, updated_at timestamp);
    CREATE TABLE workflow_deployment_version (workflow_id text, is_active boolean);
    CREATE TABLE workflow_deployment_operation (workflow_id text, status text, completed_at timestamp, updated_at timestamp);
    CREATE TABLE webhook_path_claim (workflow_id text);
    INSERT INTO workspace (id,name,owner_id,archived_at) VALUES ('old','Old','owner','2026-01-02'), ('live','Live','owner',NULL);
    INSERT INTO workflow (id,workspace_id,archived_at) VALUES ('repair','old',NULL), ('preserved','old','2026-01-01'), ('untouched','live',NULL);
    INSERT INTO workflow_schedule VALUES ('repair',NULL,NULL,'active',now(),now()), ('untouched',NULL,NULL,'active',now(),now());
    INSERT INTO webhook VALUES ('hook','repair','generic','{}',NULL,NULL,true);
    INSERT INTO chat VALUES ('repair',NULL,NULL,true);
    INSERT INTO workflow_mcp_tool VALUES ('repair',NULL,NULL);
    INSERT INTO workflow_deployment_version VALUES ('repair',true);
    INSERT INTO workflow_deployment_operation VALUES ('repair','activating',NULL,NULL), ('repair','completed',NULL,NULL);
    INSERT INTO webhook_path_claim VALUES ('repair');
  `)
}

describe('Project expand/backfill/contract against PostgreSQL', () => {
  it('automatically archives workflows and their dependent records before membership enforcement', async () => {
    await database(async (sql, url) => {
      await archiveRepairFixture(sql)
      const [repair] = (await discoverProjectBackfill(sql, 'fixture')).repairs
      await runRegisteredProjectMigration(url)
      expect(await sql`SELECT id,archived_at::text FROM workflow ORDER BY id`).toEqual([
        { id: 'preserved', archived_at: '2026-01-01 00:00:00' },
        { id: 'repair', archived_at: '2026-01-02 00:00:00' },
        { id: 'untouched', archived_at: null },
      ])
      expect(await sql`SELECT is_deployed,is_public_api FROM workflow WHERE id='repair'`).toEqual([
        { is_deployed: false, is_public_api: false },
      ])
      expect(
        await sql`SELECT status,next_run_at,last_queued_at,archived_at::text FROM workflow_schedule WHERE workflow_id='repair'`
      ).toEqual([
        {
          status: 'disabled',
          next_run_at: null,
          last_queued_at: null,
          archived_at: '2026-01-02 00:00:00',
        },
      ])
      expect(
        await sql`SELECT status,archived_at FROM workflow_schedule WHERE workflow_id='untouched'`
      ).toEqual([{ status: 'active', archived_at: null }])
      expect(await sql`SELECT is_active,archived_at::text FROM webhook`).toEqual([
        { is_active: false, archived_at: '2026-01-02 00:00:00' },
      ])
      expect(await sql`SELECT is_active,archived_at::text FROM chat`).toEqual([
        { is_active: false, archived_at: '2026-01-02 00:00:00' },
      ])
      expect(await sql`SELECT archived_at::text FROM workflow_mcp_tool`).toEqual([
        { archived_at: '2026-01-02 00:00:00' },
      ])
      expect(await sql`SELECT is_active FROM workflow_deployment_version`).toEqual([
        { is_active: false },
      ])
      expect(await sql`SELECT status FROM workflow_deployment_operation ORDER BY status`).toEqual([
        { status: 'completed' },
        { status: 'superseded' },
      ])
      expect(await sql`SELECT * FROM webhook_path_claim`).toHaveLength(0)
      const before = await sql`SELECT * FROM workflow ORDER BY id`
      await archiveProjectRepairWorkflows(sql, repair)
      expect(await sql`SELECT * FROM workflow ORDER BY id`).toEqual(before)
      expect(await sql`SELECT name FROM script_migrations`).toEqual([
        { name: '0032_project_membership' },
      ])
      expect(Object.values(await verifyProjectBackfill(sql)).every((count) => count === 0)).toBe(
        true
      )
    })
  })

  it.each(['temporary', 'persistent'] as const)(
    'retries %s archive repair contention with a bounded budget',
    async (contention) => {
      await database(async (sql, url) => {
        await archiveRepairFixture(sql)
        const held = createDeferred<void>()
        const release = createDeferred<void>()
        const holder = sql.begin(async (tx) => {
          await tx`SELECT pg_advisory_xact_lock_shared(hashtextextended('project-backfill:old', 0))`
          held.resolve()
          await release.promise
        })
        let rollbacks = 0
        try {
          await held.promise
          const migration = runRegisteredProjectMigration(url, undefined, (query) => {
            if (query.trim().toLowerCase() === 'rollback') {
              rollbacks++
              if (contention === 'temporary') release.resolve()
            }
          })
          if (contention === 'temporary') {
            await migration
            expect(rollbacks).toBe(1)
            expect(await sql`SELECT archived_at::text FROM workflow WHERE id='repair'`).toEqual([
              { archived_at: '2026-01-02 00:00:00' },
            ])
            expect(await sql`SELECT name FROM script_migrations`).toEqual([
              { name: '0032_project_membership' },
            ])
          } else {
            await expect(migration).rejects.toThrow('Project backfill target is busy')
            expect(rollbacks).toBe(3)
            expect(await sql`SELECT archived_at FROM workflow WHERE id='repair'`).toEqual([
              { archived_at: null },
            ])
            expect(await sql`SELECT * FROM script_migrations`).toHaveLength(0)
          }
        } finally {
          release.resolve()
          await holder
        }
      })
    }
  )

  it.each(['provider', 'previous-subscription'] as const)(
    'preserves the provider cleanup guard for %s webhooks',
    async (kind) => {
      await database(async (sql, url) => {
        await archiveRepairFixture(sql)
        if (kind === 'provider') await sql`UPDATE webhook SET provider = 'github'`
        else
          await sql`UPDATE webhook SET provider_config = '{"previousSubscription":{"provider":"github"}}'::json`
        await expect(runRegisteredProjectMigration(url)).rejects.toThrow(
          'external provider cleanup'
        )
        expect(await sql`SELECT archived_at,is_deployed FROM workflow WHERE id='repair'`).toEqual([
          { archived_at: null, is_deployed: true },
        ])
        expect(await sql`SELECT status FROM workflow_schedule WHERE workflow_id='repair'`).toEqual([
          { status: 'active' },
        ])
        expect(await sql`SELECT * FROM script_migrations`).toHaveLength(0)
      })
    }
  )

  it.each(['restored', 'moved', 'new-workflow', 'database-failure'] as const)(
    'rolls back automatic archive repair after %s',
    async (change) => {
      await database(async (sql) => {
        await archiveRepairFixture(sql)
        const [repair] = (await discoverProjectBackfill(sql, 'fixture')).repairs
        if (change === 'restored') await sql`UPDATE workspace SET archived_at=NULL WHERE id='old'`
        if (change === 'moved') await sql`UPDATE workflow SET workspace_id='live' WHERE id='repair'`
        if (change === 'new-workflow')
          await sql`INSERT INTO workflow (id,workspace_id) VALUES ('new','old')`
        if (change === 'database-failure')
          await sql.unsafe(`CREATE FUNCTION reject_archive() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture archive failure'; END $$;
        CREATE TRIGGER reject_archive BEFORE UPDATE ON workflow FOR EACH ROW EXECUTE FUNCTION reject_archive();`)
        await expect(archiveProjectRepairWorkflows(sql, repair)).rejects.toThrow()
        expect(await sql`SELECT archived_at FROM workflow WHERE id='repair'`).toEqual([
          { archived_at: null },
        ])
        expect(await sql`SELECT status FROM workflow_schedule WHERE workflow_id='repair'`).toEqual([
          { status: 'active' },
        ])
        expect(await sql`SELECT * FROM webhook_path_claim`).toHaveLength(1)
        if (change === 'database-failure') {
          await sql.unsafe('DROP TRIGGER reject_archive ON workflow')
          await archiveProjectRepairWorkflows(sql, repair)
          expect(await sql`SELECT archived_at::text FROM workflow WHERE id='repair'`).toEqual([
            { archived_at: '2026-01-02 00:00:00' },
          ])
        }
      })
    }
  )

  it('repairs fully assigned stale Project archive and scope without restoring environments or workflows', async () => {
    await database(async (sql, url) => {
      await sql`INSERT INTO project (id,name,owner_id,archived_at) VALUES
        ('stale','Keep identity','owner','2026-01-01'), ('archived','Keep archive','owner',NULL)`
      await sql`INSERT INTO workspace (id,name,owner_id,organization_id,project_id,archived_at) VALUES
        ('root','Root','owner','org','stale','2026-01-01'),
        ('old','Old','owner',NULL,'archived','2026-01-02')`
      await sql`INSERT INTO workspace (id,name,owner_id,organization_id,project_id,forked_from_workspace_id)
        VALUES ('child','Child','owner','org','stale','root')`
      await sql`INSERT INTO workflow VALUES ('old-flow','root','2026-01-01'), ('live-flow','child',NULL)`
      const before = await sql`SELECT id,archived_at FROM workspace ORDER BY id`
      const workflows = await sql`SELECT * FROM workflow ORDER BY id`
      await runRegisteredProjectMigration(url)
      expect(
        await sql`SELECT id,name,organization_id,archived_at::text FROM project ORDER BY id`
      ).toEqual([
        {
          id: 'archived',
          name: 'Keep archive',
          organization_id: null,
          archived_at: '2026-01-02 00:00:00',
        },
        { id: 'stale', name: 'Keep identity', organization_id: 'org', archived_at: null },
      ])
      expect(await sql`SELECT id,archived_at FROM workspace ORDER BY id`).toEqual(before)
      expect(await sql`SELECT * FROM workflow ORDER BY id`).toEqual(workflows)
      expect(Object.values(await verifyProjectBackfill(sql)).every((count) => count === 0)).toBe(
        true
      )
    })
  })

  it('reports fully assigned mixed-scope and personal-owner conflicts without changing ownership', async () => {
    await database(async (sql) => {
      await sql`INSERT INTO "user" VALUES ('other')`
      await sql`INSERT INTO project (id,name,owner_id) VALUES ('shared','Shared','owner')`
      await sql`INSERT INTO workspace (id,name,owner_id,project_id) VALUES ('root','Root','owner','shared')`
      await sql`INSERT INTO workspace (id,name,owner_id,project_id,forked_from_workspace_id)
        VALUES ('child','Child','other','shared','root')`
      expect((await discoverProjectBackfill(sql, 'fixture')).conflicts).toEqual([
        { id: 'root', reason: expect.stringContaining('owners') },
      ])
      await sql`UPDATE workspace SET organization_id = 'org' WHERE id = 'child'`
      expect((await discoverProjectBackfill(sql, 'fixture')).conflicts).toEqual([
        { id: 'root', reason: expect.stringContaining('organizations') },
      ])
      expect(await sql`SELECT owner_id FROM project`).toEqual([{ owner_id: 'owner' }])
    })
  })

  it('reports unproven multi-root grouping and accepts an exact reviewed retention decision', async () => {
    await database(async (sql, url) => {
      await sql`INSERT INTO project (id,name,owner_id) VALUES ('shared','Keep context','owner')`
      await sql`INSERT INTO workspace (id,name,owner_id,project_id) VALUES
        ('root','Root','owner','shared'), ('detached','Detached','owner','shared')`
      expect((await discoverProjectBackfill(sql, 'fixture')).conflicts).toContainEqual({
        id: 'shared',
        reason: expect.stringContaining('grouping'),
      })
      await expect(runRegisteredProjectMigration(url)).rejects.toThrow('conflicts')
      expect(await sql`SELECT id,project_id FROM workspace ORDER BY id`).toEqual([
        { id: 'detached', project_id: 'shared' },
        { id: 'root', project_id: 'shared' },
      ])
      const reviews = (await discoverProjectBackfill(sql, 'fixture')).groupings.map((group) => ({
        ...group,
        decision: 'retain' as const,
      }))
      await runRegisteredProjectMigration(url, reviews)
      expect(await sql`SELECT id,name FROM project`).toEqual([
        { id: 'shared', name: 'Keep context' },
      ])
    })
  })

  it.each(['root', 'unassigned-child'])(
    'rediscoveries Project-wide evidence after a %s changes during repair planning',
    async (changed) => {
      await database(async (sql) => {
        await sql`INSERT INTO project (id,name,owner_id,archived_at) VALUES ('shared','Shared','owner','2026-01-01')`
        await sql`INSERT INTO workspace (id,name,owner_id,project_id) VALUES ('a','A','owner','shared'),('b','B','owner','shared')`
        await sql`INSERT INTO project_workspace (project_id,workspace_id) VALUES ('shared','a'),('shared','b')`
        await sql`INSERT INTO workspace (id,name,owner_id,forked_from_workspace_id) VALUES ('c','Pending child','owner','b')`
        const manifest = await discoverProjectBackfill(sql, 'fixture')
        await sql`UPDATE workspace SET archived_at = '2026-01-02' WHERE id = ${changed === 'root' ? 'b' : 'c'}`
        await expect(assignProjectBackfillBatch(sql, [manifest.families[0]])).rejects.toThrow(
          'rediscover'
        )
        expect(await sql`SELECT archived_at IS NOT NULL AS archived FROM project`).toEqual([
          { archived: true },
        ])
        await prepareAndEnforce(sql)
        expect(await sql`SELECT archived_at FROM project`).toEqual([{ archived_at: null }])
      })
    }
  )

  it.each([false, true])(
    'replays a reviewed partial family after commit while preserving legitimate shared roots (shared=%s)',
    async (shared) => {
      await database(async (sql) => {
        await sql`INSERT INTO project(id,name,owner_id) VALUES ('existing','Keep context','owner')`
        await sql`INSERT INTO workspace(id,name,owner_id) VALUES ('root','Root','owner')`
        await sql`INSERT INTO workspace(id,name,owner_id,forked_from_workspace_id) VALUES ('child','Child','owner','root')`
        await sql`INSERT INTO project_workspace(project_id,workspace_id) VALUES ('existing','root')`
        if (shared) {
          await sql`INSERT INTO workspace(id,name,owner_id,project_id) VALUES ('other-root','Other','owner','existing')`
          await sql`INSERT INTO project_workspace(project_id,workspace_id) VALUES ('existing','other-root')`
          await sql`INSERT INTO workspace(id,name,owner_id,forked_from_workspace_id) VALUES ('other-child','Other child','owner','other-root')`
        }
        const manifest = await discoverProjectBackfill(sql, 'fixture')
        const family = manifest.families.find((item) => item.rootId === 'root')
        if (!family) throw new Error('Missing partial family')
        expect(await assignProjectBackfillBatch(sql, [family])).toMatchObject({
          assigned: 2,
          projectsCreated: 0,
        })
        expect(await assignProjectBackfillBatch(sql, [family])).toMatchObject({
          assigned: 0,
          alreadyAssigned: 2,
          projectsCreated: 0,
        })
        if (shared) {
          const other = manifest.families.find((item) => item.rootId === 'other-root')
          if (!other) throw new Error('Missing other partial family')
          expect(await assignProjectBackfillBatch(sql, [other])).toMatchObject({
            assigned: 1,
            projectsCreated: 0,
          })
          expect(await assignProjectBackfillBatch(sql, [other])).toMatchObject({
            assigned: 0,
            alreadyAssigned: 2,
            projectsCreated: 0,
          })
        }
        expect(await sql`SELECT id,name FROM project`).toEqual([
          { id: 'existing', name: 'Keep context' },
        ])
        expect(
          await sql`SELECT id FROM workspace WHERE project_id IS DISTINCT FROM 'existing'`
        ).toHaveLength(0)
      })
    }
  )

  it('runs registered assignment before enforcement for forks, singletons and archived families', async () => {
    await database(async (sql, url) => {
      await sql`INSERT INTO workspace (id,name,owner_id,archived_at) VALUES
        ('root','Root','owner',NULL), ('single','Single','owner',NULL),
        ('archived','Archived','owner','2026-01-01')`
      await sql`INSERT INTO workspace (id,name,owner_id,forked_from_workspace_id)
        VALUES ('child','Child','owner','root')`
      await runRegisteredProjectMigration(url)
      expect(await sql`SELECT id FROM workspace WHERE project_id IS NULL`).toHaveLength(0)
      expect(await sql`SELECT id FROM project`).toHaveLength(3)
      expect(
        await sql`SELECT DISTINCT project_id FROM workspace WHERE id IN ('root','child')`
      ).toHaveLength(1)
      expect(await sql`SELECT id FROM project WHERE archived_at IS NOT NULL`).toHaveLength(1)
      expect(await sql`SELECT to_regclass('project_workspace')::text AS connector`).toEqual([
        { connector: null },
      ])
      expect(await sql`SELECT to_regclass('public.project_membership_rollout') AS marker`).toEqual([
        { marker: null },
      ])
      const assignments = await sql`SELECT id,project_id FROM workspace ORDER BY id`
      await runRegisteredProjectMigration(url)
      expect(await sql`SELECT id,project_id FROM workspace ORDER BY id`).toEqual(assignments)
      await expect(
        sql`INSERT INTO workspace (id,name,owner_id) VALUES ('bad','Bad','owner')`
      ).rejects.toSatisfy((error: unknown) => getPostgresErrorCode(error) === '23502')
    })
  })

  it('preserves legacy Project identity through a mixed fork family and a detached column assignment', async () => {
    await database(async (sql, url) => {
      await sql`INSERT INTO project (id,name,owner_id) VALUES
        ('original','Keep original context','owner'), ('detached','Keep detached context','owner')`
      await sql`INSERT INTO workspace (id,name,owner_id,project_id,forked_from_workspace_id) VALUES
        ('root','Root','owner',NULL,NULL), ('child','Child','owner','original','root'),
        ('unassigned','Unassigned','owner',NULL,'child'),
        ('detached','Detached','owner','detached',NULL)`
      await sql`INSERT INTO project_workspace (project_id,workspace_id) VALUES
        ('original','root'), ('original','detached')`
      await sql`INSERT INTO workflow VALUES ('flow','root',NULL)`
      await runRegisteredProjectMigration(url)
      expect(await sql`SELECT id,name FROM project ORDER BY id`).toEqual([
        { id: 'detached', name: 'Keep detached context' },
        { id: 'original', name: 'Keep original context' },
      ])
      expect(await sql`SELECT id,project_id FROM workspace ORDER BY id`).toEqual([
        { id: 'child', project_id: 'original' },
        { id: 'detached', project_id: 'detached' },
        { id: 'root', project_id: 'original' },
        { id: 'unassigned', project_id: 'original' },
      ])
      expect(await sql`SELECT id,workspace_id FROM workflow`).toEqual([
        { id: 'flow', workspace_id: 'root' },
      ])
      expect(await sql`SELECT to_regclass('project_workspace')::text AS connector`).toEqual([
        { connector: null },
      ])
      expect(await sql`SELECT name FROM script_migrations`).toEqual([
        { name: '0032_project_membership' },
      ])
    })
  })

  it('copies exact legacy memberships across independent roots without changing Project lifecycle or the connector', async () => {
    await database(async (sql) => {
      await sql`INSERT INTO project (id,name,owner_id) VALUES ('existing','Existing','owner')`
      await sql`INSERT INTO workspace (id,name,owner_id,archived_at) VALUES
        ('a-archived','Archived','owner','2026-01-01'), ('b-active','Active','owner',NULL)`
      await sql`INSERT INTO project_workspace (project_id,workspace_id) VALUES
        ('existing','a-archived'), ('existing','b-active')`
      const before =
        await sql`SELECT project_id,workspace_id FROM project_workspace ORDER BY workspace_id`
      const manifest = await discoverProjectBackfill(sql, 'fixture')
      for (const family of manifest.families) {
        expect(await assignProjectBackfillBatch(sql, [family])).toMatchObject({
          assigned: 1,
          projectsCreated: 0,
        })
      }
      expect(await sql`SELECT id,project_id FROM workspace ORDER BY id`).toEqual([
        { id: 'a-archived', project_id: 'existing' },
        { id: 'b-active', project_id: 'existing' },
      ])
      expect(await sql`SELECT id,archived_at FROM project`).toEqual([
        { id: 'existing', archived_at: null },
      ])
      expect(
        await sql`SELECT project_id,workspace_id FROM project_workspace ORDER BY workspace_id`
      ).toEqual(before)
      await prepareAndEnforce(sql)
    })
  })

  it('rejects changed legacy assignment evidence before writing and accepts a fresh review', async () => {
    await database(async (sql) => {
      await sql`INSERT INTO project (id,name,owner_id) VALUES ('first','First','owner'),('second','Second','owner')`
      await sql`INSERT INTO workspace (id,name,owner_id) VALUES ('root','Root','owner')`
      await sql`INSERT INTO project_workspace (project_id,workspace_id) VALUES ('first','root')`
      const manifest = await discoverProjectBackfill(sql, 'fixture')
      await sql`UPDATE project_workspace SET project_id = 'second' WHERE workspace_id = 'root'`
      await expect(assignProjectBackfillBatch(sql, manifest.families)).rejects.toThrow('changed')
      expect(await sql`SELECT project_id FROM workspace`).toEqual([{ project_id: null }])
      expect(await sql`SELECT id FROM project ORDER BY id`).toEqual([
        { id: 'first' },
        { id: 'second' },
      ])
      const reviewed = await discoverProjectBackfill(sql, 'fixture')
      expect(await assignProjectBackfillBatch(sql, reviewed.families)).toMatchObject({
        assigned: 1,
        projectsCreated: 0,
      })
      expect(await sql`SELECT project_id FROM workspace`).toEqual([{ project_id: 'second' }])
    })
  })

  it('releases a batch promptly when its legacy assignment row is being changed', async () => {
    await database(async (sql) => {
      await sql`INSERT INTO project (id,name,owner_id) VALUES ('first','First','owner'),('second','Second','owner')`
      await sql`INSERT INTO workspace (id,name,owner_id) VALUES ('root','Root','owner')`
      await sql`INSERT INTO project_workspace (project_id,workspace_id) VALUES ('first','root')`
      const manifest = await discoverProjectBackfill(sql, 'fixture')
      await sql.begin(async (tx) => {
        await tx`UPDATE project_workspace SET project_id = 'second' WHERE workspace_id = 'root'`
        await expect(assignProjectBackfillBatch(sql, manifest.families)).rejects.toSatisfy(
          (error: unknown) => getPostgresErrorCode(error) === '55P03'
        )
        await tx`SET LOCAL lock_timeout = '100ms'`
        await tx`UPDATE workspace SET name = 'Still editable' WHERE id = 'root'`
        expect(await tx`SELECT project_id FROM workspace`).toEqual([{ project_id: null }])
      })
      await expect(assignProjectBackfillBatch(sql, manifest.families)).rejects.toThrow('changed')
      const reviewed = await discoverProjectBackfill(sql, 'fixture')
      expect(await assignProjectBackfillBatch(sql, reviewed.families)).toMatchObject({
        assigned: 1,
        projectsCreated: 0,
      })
      expect(await sql`SELECT project_id FROM workspace`).toEqual([{ project_id: 'second' }])
    })
  })

  it('defers a legacy Project mutation without blocking unrelated assignment', async () => {
    await database(async (sql) => {
      await sql`INSERT INTO project (id,name,owner_id) VALUES ('legacy','Legacy','owner')`
      await sql`INSERT INTO workspace (id,name,owner_id) VALUES ('a-legacy','Legacy','owner'),('b-free','Free','owner')`
      await sql`INSERT INTO project_workspace (project_id,workspace_id) VALUES ('legacy','a-legacy')`
      const manifest = await discoverProjectBackfill(sql, 'fixture')
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended('project:legacy',0))`
        await expect(assignProjectBackfillBatch(sql, [manifest.families[0]])).rejects.toThrow(
          'busy'
        )
        expect(await assignProjectBackfillBatch(sql, [manifest.families[1]])).toMatchObject({
          assigned: 1,
        })
        expect(await sql`SELECT project_id FROM workspace WHERE id = 'a-legacy'`).toEqual([
          { project_id: null },
        ])
      })
      expect(await assignProjectBackfillBatch(sql, [manifest.families[0]])).toMatchObject({
        assigned: 1,
        projectsCreated: 0,
      })
    })
  })

  it('retries the registered backfill after a failed batch without repeating committed assignments', async () => {
    await database(async (sql, url) => {
      await sql`INSERT INTO workspace (id,name,owner_id) SELECT lpad(n::text,3,'0'), 'Env ' || n,'owner' FROM generate_series(1,401) n`
      await sql.unsafe(`CREATE FUNCTION reject_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.name = 'Env 275 - Project' THEN RAISE EXCEPTION 'fixture failure'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER reject_fixture BEFORE INSERT ON project FOR EACH ROW EXECUTE FUNCTION reject_fixture();`)
      await expect(runRegisteredProjectMigration(url)).rejects.toThrow('fixture failure')
      const assignments =
        await sql`SELECT id,project_id FROM workspace WHERE project_id IS NOT NULL ORDER BY id`
      expect(assignments).toHaveLength(200)
      expect(await sql`SELECT name FROM script_migrations`).toHaveLength(0)
      expect(await sql`SELECT to_regclass('project_workspace')::text AS connector`).toEqual([
        { connector: 'project_workspace' },
      ])
      await sql`DROP TRIGGER reject_fixture ON project`
      await runRegisteredProjectMigration(url)
      expect(
        await sql`SELECT id,project_id FROM workspace WHERE id = ANY(${assignments.map((row) => row.id)}) ORDER BY id`
      ).toEqual(assignments)
      expect(await sql`SELECT id FROM project`).toHaveLength(401)
      expect(await sql`SELECT name FROM script_migrations`).toEqual([
        { name: '0032_project_membership' },
      ])
    })
  })

  it.each(['distinct', 'shared'] as const)(
    'bulk-loads %s Project evidence while preserving identity and replay',
    async (shape) => {
      await database(async (sql) => {
        await sql`INSERT INTO project (id,name,owner_id)
          SELECT 'project-' || n, 'Existing ' || n, 'owner'
          FROM generate_series(1, ${shape === 'shared' ? 1 : 50}) n`
        await sql`INSERT INTO workspace (id,name,owner_id,organization_id)
          SELECT 'workspace-' || lpad(n::text,3,'0'), 'Environment ' || n, 'owner', 'org'
          FROM generate_series(1,50) n`
        await sql`INSERT INTO project_workspace (project_id,workspace_id)
          SELECT 'project-' || CASE WHEN ${shape === 'shared'} THEN 1 ELSE n END,
            'workspace-' || lpad(n::text,3,'0') FROM generate_series(1,50) n`
        const expected =
          await sql`SELECT workspace_id AS id, project_id FROM project_workspace ORDER BY workspace_id`
        const manifest = await discoverProjectBackfill(sql, 'fixture')
        expect(manifest.conflicts).toHaveLength(0)
        expect(await assignProjectBackfillBatch(sql, manifest.families)).toMatchObject({
          assigned: 50,
          projectsCreated: 0,
        })
        expect(await sql`SELECT id,project_id FROM workspace ORDER BY id`).toEqual(expected)
        expect(
          await sql`SELECT id FROM project WHERE organization_id IS DISTINCT FROM 'org'`
        ).toHaveLength(0)
        expect(await assignProjectBackfillBatch(sql, manifest.families)).toMatchObject({
          assigned: 0,
          alreadyAssigned: 50,
          projectsCreated: 0,
        })
        expect(Object.values(await verifyProjectBackfill(sql)).every((count) => count === 0)).toBe(
          true
        )
      })
    }
  )

  it('commits unrelated assignments while a family stays busy and resumes before enforcement', async () => {
    await database(async (sql, url) => {
      await sql`INSERT INTO workspace (id,name,owner_id) VALUES ('a-busy','Busy','owner'),('b-free','Free','owner')`
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock_shared(hashtextextended('project-backfill:a-busy',0))`
        await expect(runRegisteredProjectMigration(url)).rejects.toThrow('backfill incomplete')
        expect(await sql`SELECT id FROM workspace WHERE project_id IS NOT NULL`).toEqual([
          { id: 'b-free' },
        ])
        expect(await sql`SELECT name FROM script_migrations`).toHaveLength(0)
        expect(await sql`SELECT to_regclass('project_workspace')::text AS connector`).toEqual([
          { connector: 'project_workspace' },
        ])
      })
      await runRegisteredProjectMigration(url)
      expect(await sql`SELECT id FROM project`).toHaveLength(2)
      expect(await sql`SELECT id FROM workspace WHERE project_id IS NULL`).toHaveLength(0)
    })
  })

  it('stops the registered migration for unresolved ownership before installing enforcement', async () => {
    await database(async (sql, url) => {
      await sql`INSERT INTO workspace (id,name,owner_id) VALUES ('root','Root','owner')`
      await sql`INSERT INTO "user" VALUES ('other')`
      await sql`INSERT INTO workspace (id,name,owner_id,forked_from_workspace_id) VALUES ('child','Child','other','root')`
      await expect(runRegisteredProjectMigration(url)).rejects.toThrow('Resolve Project conflicts')
      expect(await sql`SELECT id FROM project`).toHaveLength(0)
      expect(await sql`SELECT name FROM script_migrations`).toHaveLength(0)
      expect(await sql`SELECT to_regclass('project_workspace')::text AS connector`).toEqual([
        { connector: 'project_workspace' },
      ])
      await sql`UPDATE workspace SET owner_id = 'owner' WHERE id = 'child'`
      await runRegisteredProjectMigration(url)
      expect(await sql`SELECT id FROM project`).toHaveLength(1)
    })
  })

  it('enforces public membership across a shadow search path and restores the caller path', async () => {
    await database(async (sql, url) => {
      await sql`INSERT INTO project (id,name,owner_id) VALUES ('retained','Retained','owner')`
      await sql`CREATE SCHEMA shadow`
      await sql`CREATE TABLE shadow.project (LIKE public.project INCLUDING ALL)`
      await sql`CREATE TABLE shadow.workspace (LIKE public.workspace INCLUDING ALL)`
      await sql`CREATE TABLE shadow.workflow (LIKE public.workflow INCLUDING ALL)`
      await sql`CREATE TABLE shadow.project_workspace (project_id text, workspace_id text)`
      await sql`INSERT INTO shadow.workspace (id,name,owner_id) VALUES ('shadow','Untouched','owner')`
      const scoped = postgres(url, {
        max: 1,
        connection: { search_path: 'shadow,public' },
        onnotice: () => {},
      })
      try {
        await expect(enforceProjectMembership(scoped)).rejects.toThrow('nonempty Projects')
        expect(await scoped`SHOW search_path`).toEqual([{ search_path: 'shadow,public' }])
        await sql`INSERT INTO workspace (id,name,owner_id,project_id) VALUES ('env','Environment','owner','retained')`
        await enforceProjectMembership(scoped)
        expect(await scoped`SHOW search_path`).toEqual([{ search_path: 'shadow,public' }])
        expect(await sql`SELECT to_regclass('public.project_workspace') AS connector`).toEqual([
          { connector: null },
        ])
        expect(
          await sql`SELECT attnotnull FROM pg_attribute WHERE attrelid = 'public.workspace'::regclass AND attname = 'project_id'`
        ).toEqual([{ attnotnull: true }])
        expect(
          await sql`SELECT count(*)::int AS count FROM pg_trigger WHERE tgrelid IN ('public.workspace'::regclass,'public.project'::regclass) AND NOT tgisinternal`
        ).toEqual([{ count: 0 }])
        expect(await scoped`SELECT id,project_id FROM workspace`).toEqual([
          { id: 'shadow', project_id: null },
        ])
        expect(
          await sql`SELECT to_regclass('shadow.project_workspace') IS NOT NULL AS retained`
        ).toEqual([{ retained: true }])
        expect(
          await sql`SELECT attnotnull FROM pg_attribute WHERE attrelid = 'shadow.workspace'::regclass AND attname = 'project_id'`
        ).toEqual([{ attnotnull: false }])
        expect(
          await sql`SELECT count(*)::int AS count FROM pg_trigger WHERE tgrelid IN ('shadow.workspace'::regclass,'shadow.project'::regclass) AND NOT tgisinternal`
        ).toEqual([{ count: 0 }])
        await scoped`UPDATE public.workspace SET name = 'Updated' WHERE id = 'env'`
        await expect(
          scoped`UPDATE public.workspace SET organization_id = 'org' WHERE id = 'env'`
        ).rejects.toMatchObject({ code: '23503' })
        expect(await sql`SELECT name,archived_at FROM public.workspace`).toEqual([
          { name: 'Updated', archived_at: null },
        ])
      } finally {
        await scoped.end({ timeout: 2 })
      }
    })
  })

  it('requires completed assignments before final enforcement and leaves missing assignments untouched', async () => {
    await database(async (sql) => {
      await sql`INSERT INTO workspace (id,name,owner_id) VALUES ('legacy','Legacy','owner')`
      await expect(applyMigration(sql, migration)).rejects.toThrow('preparation is incomplete')
      expect(await sql`SELECT id FROM project`).toHaveLength(0)
      expect(await sql`SELECT id FROM workspace WHERE project_id IS NULL`).toHaveLength(1)
      await prepareAndEnforce(sql)
      expect(Object.values(await verifyProjectBackfill(sql)).every((count) => count === 0)).toBe(
        true
      )
    })
  })

  it('rolls back an entire singleton batch on failure without losing earlier commits', async () => {
    await database(async (sql) => {
      await sql`INSERT INTO workspace (id,name,owner_id) SELECT lpad(n::text,3,'0'), 'Env ' || n,'owner' FROM generate_series(1,101) n`
      const manifest = await discoverProjectBackfill(sql, 'fixture')
      expect(await assignProjectBackfillBatch(sql, manifest.families.slice(0, 50))).toMatchObject({
        assigned: 50,
        projectsCreated: 50,
      })
      await sql.unsafe(`CREATE FUNCTION reject_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.name = 'Env 75 - Project' THEN RAISE EXCEPTION 'fixture failure'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER reject_fixture BEFORE INSERT ON project FOR EACH ROW EXECUTE FUNCTION reject_fixture();`)
      await expect(
        assignProjectBackfillBatch(sql, manifest.families.slice(50, 100))
      ).rejects.toThrow('fixture failure')
      expect(await sql`SELECT id FROM project`).toHaveLength(50)
      expect(await sql`SELECT id FROM workspace WHERE project_id IS NULL`).toHaveLength(51)
      await sql`DROP TRIGGER reject_fixture ON project`
      expect(await assignProjectBackfillBatch(sql, manifest.families.slice(50, 100))).toMatchObject(
        { assigned: 50 }
      )
      expect(await assignProjectBackfillBatch(sql, manifest.families.slice(0, 50))).toMatchObject({
        assigned: 0,
        alreadyAssigned: 50,
        projectsCreated: 0,
      })
      expect(await sql`SELECT id FROM project`).toHaveLength(100)
    })
  })

  it('rejects a stale owner or archive plan without writing and reports archive repairs during discovery', async () => {
    await database(async (sql) => {
      await sql`INSERT INTO workspace (id,name,owner_id) VALUES ('root','Root','owner')`
      const manifest = await discoverProjectBackfill(sql, 'fixture')
      await sql`INSERT INTO "user" VALUES ('next-owner')`
      await sql`UPDATE workspace SET owner_id = 'next-owner'`
      await expect(assignProjectBackfillBatch(sql, manifest.families)).rejects.toThrow('changed')
      expect(await sql`SELECT id FROM project`).toHaveLength(0)
      await sql`UPDATE workspace SET owner_id = 'owner', archived_at = now()`
      await sql`INSERT INTO workflow VALUES ('flow','root',NULL)`
      await expect(assignProjectBackfillBatch(sql, manifest.families)).rejects.toThrow('changed')
      const next = await discoverProjectBackfill(sql, 'fixture')
      expect(next.repairs).toMatchObject([{ workspaceId: 'root', workflowIds: ['flow'] }])
      await expect(assignProjectBackfillBatch(sql, next.families)).rejects.toThrow('Archive repair')
      expect(await sql`SELECT id FROM project`).toHaveLength(0)
    })
  })
})
