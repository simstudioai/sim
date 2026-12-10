import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  assignProjectBackfillBatch,
  discoverProjectBackfill,
} from '@sim/db/maintenance/project-backfill'
import {
  applyMigration,
  constraintFailure,
  database,
  migration,
  prepare,
  prepareAndEnforce,
  seed,
} from '@sim/db/scripts/project-contract.test-helpers'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { describe, expect, it } from 'vitest'

describe('Project expand/backfill/contract against PostgreSQL', () => {
  it('releases installation table locks when the migration client stalls between statements', async () => {
    await database(async (sql, url) => {
      const result = await promisify(execFile)(
        'bun',
        [
          '--no-env-file',
          '-e',
          `
        import { readFile } from 'node:fs/promises';
        import { sleep } from '@sim/utils/helpers';
        import postgres from 'postgres';
        const sql = postgres(process.env.TEST_DATABASE_URL, { max: 1, onnotice: () => undefined });
        const observer = postgres(process.env.TEST_DATABASE_URL, { max: 1 });
        const [{ pid }] = await sql.unsafe('SELECT pg_backend_pid() AS pid');
        const locks = async () => (await observer.unsafe(
          "SELECT count(*)::int AS count FROM pg_locks WHERE pid = $1 AND mode = 'AccessExclusiveLock' AND granted",
          [pid]
        ))[0].count;
        const migration = await readFile('maintenance/project-membership.sql', 'utf8');
        for (const statement of migration.split('--> statement-breakpoint')) {
          await sql.unsafe(statement);
          if (statement.includes('LOCK TABLE workspace,')) {
            const before = await locks();
            await sleep(6500);
            const result = JSON.stringify({ before, after: await locks() });
            await new Promise((resolve, reject) => process.stdout.write(result, (error) => error ? reject(error) : resolve()));
            process.exit(0);
          }
        }
        process.exit(1);
      `,
        ],
        {
          cwd: new URL('..', import.meta.url),
          env: { ...process.env, TEST_DATABASE_URL: url },
          timeout: 12000,
        }
      )
      expect(JSON.parse(result.stdout)).toEqual({ before: 2, after: 0 })
      await sql.begin(async (tx) => {
        await tx`SET LOCAL statement_timeout = '500ms'`
        await tx`INSERT INTO project (id, name, owner_id) VALUES ('live-project', 'Live project', 'owner')`
        await tx`INSERT INTO workspace (id, project_id, name, owner_id) VALUES ('live', 'live-project', 'Live', 'owner')`
        await tx`SELECT * FROM project`
      })
      await prepareAndEnforce(sql)
      expect(
        await sql`SELECT id FROM workspace WHERE id = 'live' AND project_id = 'live-project'`
      ).toHaveLength(1)
    })
  }, 15000)

  it('backfills legacy environments before installing mandatory membership', async () => {
    await database(async (sql) => {
      await sql`INSERT INTO workspace (id, name, owner_id) VALUES ('legacy', 'Legacy', 'owner')`
      await prepareAndEnforce(sql)
      expect(
        await sql`SELECT 1 FROM workspace WHERE id = 'legacy' AND project_id IS NOT NULL`
      ).toHaveLength(1)
      await expect(
        sql`INSERT INTO workspace (id, name, owner_id) VALUES ('unassigned', 'Invalid', 'owner')`
      ).rejects.toSatisfy((error: unknown) => getPostgresErrorCode(error) === '23502')
      expect(await sql`SELECT 1 FROM workspace WHERE id = 'unassigned'`).toHaveLength(0)
    })
  })

  it('rebuilds an interrupted unique index before attaching native constraints', async () => {
    await database(async (sql) => {
      await sql`INSERT INTO workspace (id,name,owner_id) VALUES ('root','Root','owner')`
      await prepare(sql)
      const prefix = migration.slice(0, migration.indexOf('CREATE UNIQUE INDEX CONCURRENTLY'))
      await applyMigration(sql, prefix)
      const held = createDeferred<void>()
      const release = createDeferred<void>()
      const reader = sql.begin(async (tx) => {
        await tx`SELECT id FROM project`
        held.resolve()
        await release.promise
      })
      await held.promise
      try {
        await expect(
          applyMigration(
            sql,
            `SET statement_timeout = '100ms';
          --> statement-breakpoint
          CREATE UNIQUE INDEX CONCURRENTLY project_id_organization_scope_unique
          ON project(id,organization_scope_key);`
          )
        ).rejects.toSatisfy((error: unknown) => getPostgresErrorCode(error) === '57014')
      } finally {
        release.resolve()
        await reader
      }
      expect(
        await sql`SELECT indisvalid FROM pg_index WHERE indexrelid = 'project_id_organization_scope_unique'::regclass`
      ).toEqual([{ indisvalid: false }])
      await applyMigration(sql, migration)
      await applyMigration(sql, migration)
      expect(
        await sql`SELECT convalidated FROM pg_constraint WHERE conname = 'workspace_project_organization_fk'`
      ).toEqual([{ convalidated: true }])
    })
  })

  it('supports a fresh database, repeated installation, and atomic first-environment creation', async () => {
    await database(async (sql) => {
      await prepareAndEnforce(sql)
      await prepareAndEnforce(sql)
      await sql.begin(async (tx) => {
        await tx`INSERT INTO project (id, name, owner_id) VALUES ('new', 'New', 'owner')`
        await tx`INSERT INTO workspace (id, project_id, name, owner_id) VALUES ('first', 'new', 'First', 'owner')`
        await tx`INSERT INTO workflow VALUES ('flow', 'first', NULL)`
      })
      await sql`INSERT INTO project (id, name, owner_id) VALUES ('empty', 'Empty', 'owner')`
      expect(await sql`SELECT 1 FROM project`).toHaveLength(2)
    })
  })

  it('rejects invalid scope/fork changes and commits an atomic subtree disconnect', async () => {
    await database(async (sql) => {
      await seed(sql)
      await prepareAndEnforce(sql)
      await expect(
        sql`UPDATE workspace SET organization_id = 'org' WHERE id = 'child'`
      ).rejects.toSatisfy(constraintFailure)
      await expect(
        sql`UPDATE workspace SET project_id = NULL WHERE id = 'child'`
      ).rejects.toSatisfy((error: unknown) => getPostgresErrorCode(error) === '23502')
      await expect(
        sql.begin(async (tx) => {
          await tx`INSERT INTO project (id, name, owner_id) VALUES ('detached', 'Detached', 'owner')`
          await tx`UPDATE workspace SET project_id = 'detached' WHERE id = 'child'`
        })
      ).rejects.toSatisfy(constraintFailure)
      await sql.begin(async (tx) => {
        await tx`INSERT INTO project (id, name, owner_id) VALUES ('detached', 'Detached', 'owner')`
        await tx`UPDATE workspace SET project_id = 'detached' WHERE id = 'child'`
        await tx`UPDATE workspace SET forked_from_workspace_id = NULL WHERE id = 'child'`
      })
      expect(await sql`SELECT DISTINCT project_id FROM workspace`).toHaveLength(2)
      await expect(sql`DELETE FROM project WHERE id = 'detached'`).rejects.toSatisfy(
        (error: unknown) => getPostgresErrorCode(error) === '23503'
      )
    })
  })

  it.each([
    [null, 'org'],
    ['org', null],
    ['org', 'other'],
  ])('rejects organization mismatch %s / %s on both sides', async (projectOrg, workspaceOrg) => {
    await database(async (sql) => {
      await seed(sql)
      await sql`INSERT INTO organization VALUES ('other')`
      await sql.begin(async (tx) => {
        await tx`UPDATE project SET organization_id = ${projectOrg}`
        await tx`UPDATE workspace SET organization_id = ${projectOrg}`
      })
      await expect(
        sql`UPDATE workspace SET organization_id = ${workspaceOrg} WHERE id = 'child'`
      ).rejects.toSatisfy(constraintFailure)
      await expect(sql`UPDATE project SET organization_id = ${workspaceOrg}`).rejects.toSatisfy(
        constraintFailure
      )
      await sql.begin(async (tx) => {
        await tx`UPDATE workspace SET organization_id = ${workspaceOrg}`
        await tx`UPDATE project SET organization_id = ${workspaceOrg}`
      })
      expect(
        await sql`SELECT 1 FROM workspace w JOIN project p ON p.id = w.project_id
        WHERE w.organization_id IS DISTINCT FROM p.organization_id`
      ).toHaveLength(0)
    })
  })

  it('keeps generated scope keys distinct from organization identifiers and rejects overrides', async () => {
    await database(async (sql) => {
      await seed(sql)
      await sql`INSERT INTO organization VALUES ('personal')`
      await expect(
        sql`UPDATE workspace SET organization_id = 'personal' WHERE id = 'child'`
      ).rejects.toSatisfy(constraintFailure)
      await expect(
        sql`UPDATE workspace SET organization_scope_key = 'organization:org' WHERE id = 'child'`
      ).rejects.toSatisfy((error: unknown) => getPostgresErrorCode(error) === '428C9')
    })
  })

  it('checks parent moves, allows atomic subtree moves and preserves membership on parent deletion', async () => {
    await database(async (sql) => {
      await seed(sql)
      const [source] = await sql`SELECT project_id FROM workspace WHERE id = 'root'`
      await sql`INSERT INTO project (id,name,owner_id) VALUES ('target','Target','owner')`
      await sql`INSERT INTO workspace (id,project_id,name,owner_id,forked_from_workspace_id)
        VALUES ('grandchild',${source.project_id},'Grandchild','owner','child')`
      const before = await sql`SELECT id,xmin::text,updated_at FROM project ORDER BY id`
      await expect(
        sql`UPDATE workspace SET project_id = 'target' WHERE id = 'root'`
      ).rejects.toSatisfy(constraintFailure)
      await sql.begin(async (tx) => {
        await tx`UPDATE workspace SET project_id = 'target' WHERE id = 'child'`
        await tx`UPDATE workspace SET project_id = 'target' WHERE id = 'grandchild'`
        await tx`UPDATE workspace SET forked_from_workspace_id = NULL WHERE id = 'child'`
      })
      await sql`DELETE FROM workspace WHERE id = 'child'`
      expect(
        await sql`SELECT project_id,forked_from_workspace_id FROM workspace WHERE id = 'grandchild'`
      ).toEqual([{ project_id: 'target', forked_from_workspace_id: null }])
      expect(await sql`SELECT id,xmin::text,updated_at FROM project ORDER BY id`).toEqual(before)
      expect(
        await sql`SELECT tgname FROM pg_trigger WHERE tgrelid IN ('workspace'::regclass,'project'::regclass)
        AND NOT tgisinternal`
      ).toHaveLength(0)
    })
  })

  it.each(['read committed', 'repeatable read'] as const)(
    'rejects a stale fork insertion after its parent moves under %s without touching Projects',
    async (isolation) => {
      await database(async (sql) => {
        await seed(sql)
        await sql`DELETE FROM workspace WHERE id = 'child'`
        await sql`INSERT INTO project (id,name,owner_id) VALUES ('target','Target','owner')`
        const before = await sql`SELECT id,xmin::text FROM project ORDER BY id`
        await expect(
          sql.begin(`isolation level ${isolation}`, async (tx) => {
            const [parent] = await tx`SELECT project_id FROM workspace WHERE id = 'root'`
            await sql`UPDATE workspace SET project_id = 'target' WHERE id = 'root'`
            await tx`INSERT INTO workspace (id,project_id,name,owner_id,forked_from_workspace_id)
            VALUES ('stale-child',${parent.project_id},'Stale','owner','root')`
          })
        ).rejects.toSatisfy((error: unknown) =>
          ['23503', '40001'].includes(getPostgresErrorCode(error) ?? '')
        )
        expect(await sql`SELECT id FROM workspace WHERE id = 'stale-child'`).toHaveLength(0)
        expect(await sql`SELECT id,xmin::text FROM project ORDER BY id`).toEqual(before)
      })
    }
  )

  it.each(['read committed', 'repeatable read'] as const)(
    'rejects stale organization assignment under %s',
    async (isolation) => {
      await database(async (sql) => {
        await seed(sql)
        await expect(
          sql.begin(`isolation level ${isolation}`, async (tx) => {
            const [parent] = await tx`SELECT id,organization_id FROM project`
            await sql.begin(async (move) => {
              await move`UPDATE project SET organization_id = 'org'`
              await move`UPDATE workspace SET organization_id = 'org'`
            })
            await tx`INSERT INTO workspace (id,project_id,name,owner_id,organization_id)
            VALUES ('stale',${parent.id},'Stale','owner',${parent.organization_id})`
          })
        ).rejects.toSatisfy((error: unknown) =>
          ['23503', '40001'].includes(getPostgresErrorCode(error) ?? '')
        )
        expect(await sql`SELECT id FROM workspace WHERE id = 'stale'`).toHaveLength(0)
      })
    }
  )

  it('allows concurrent workflow lifecycle writes without rewriting or locking their Project', async () => {
    await database(async (sql) => {
      await seed(sql)
      const before = await sql`SELECT id, xmin::text FROM project`
      const held = createDeferred<void>()
      const release = createDeferred<void>()
      const writer = sql.begin(async (tx) => {
        await tx`INSERT INTO workflow VALUES ('first', 'root', NULL)`
        held.resolve()
        await release.promise
      })
      await held.promise
      try {
        await sql.begin(async (tx) => {
          await tx`SET LOCAL statement_timeout = '500ms'`
          await tx`INSERT INTO workflow VALUES ('same-workspace', 'root', NULL), ('other-workspace', 'child', NULL)`
          await tx`UPDATE workflow SET archived_at = now() WHERE id = 'other-workspace'`
          await tx`UPDATE workflow SET workspace_id = 'child' WHERE id = 'same-workspace'`
          await tx`DELETE FROM workflow WHERE id = 'other-workspace'`
        })
      } finally {
        release.resolve()
        await writer
      }
      expect(await sql`SELECT id, xmin::text FROM project`).toEqual(before)
      expect(
        await sql`SELECT id FROM workflow WHERE id = 'same-workspace' AND workspace_id = 'child'`
      ).toHaveLength(1)
    })
  })

  it('refuses enforcement when an archived Project retains an active workflow', async () => {
    await database(async (sql) => {
      await sql`INSERT INTO workspace (id, name, owner_id) VALUES ('root', 'Root', 'owner')`
      await sql`INSERT INTO project (id, name, owner_id, archived_at) VALUES ('existing', 'Existing', 'owner', now())`
      await sql`UPDATE workspace SET project_id = 'existing', archived_at = now()`
      await sql`INSERT INTO workflow VALUES ('flow', 'root', NULL)`
      await expect(applyMigration(sql, migration)).rejects.toSatisfy(
        (error: unknown) => getPostgresErrorCode(error) === '55000'
      )
      expect(await sql`SELECT to_regclass('project_workspace')::text AS name`).toEqual([
        { name: 'project_workspace' },
      ])
      await sql`UPDATE workflow SET archived_at = now()`
      await applyMigration(sql, migration)
    })
  })
  it('groups fork families, preserves partial assignments, and retains archived and detached Projects on replay', async () => {
    await database(async (sql) => {
      await sql`INSERT INTO "user" VALUES ('other-owner')`
      await sql`INSERT INTO workspace (id, name, owner_id, organization_id, forked_from_workspace_id, archived_at) VALUES
        ('a-root', 'Production', 'owner', 'org', NULL, NULL),
        ('b-child', 'Staging', 'other-owner', 'org', 'a-root', NULL),
        ('c-grandchild', 'Dev', 'owner', 'org', 'b-child', NULL),
        ('d-detached', 'Detached', 'owner', NULL, NULL, NULL),
        ('e-child', 'Child', 'owner', NULL, 'd-detached', NULL),
        ('f-archived', 'Archive', 'owner', NULL, NULL, '2025-01-01'),
        ('g-archived', 'Archive child', 'owner', NULL, 'f-archived', '2025-02-01')`
      await sql`INSERT INTO project (id, name, owner_id, organization_id) VALUES ('existing', 'Keep name', 'owner', 'org')`
      await sql`INSERT INTO project_workspace (project_id, workspace_id) VALUES ('existing', 'a-root')`
      await prepareAndEnforce(sql)
      expect(await sql`SELECT id FROM workspace WHERE project_id = 'existing' ORDER BY id`).toEqual(
        [{ id: 'a-root' }, { id: 'b-child' }, { id: 'c-grandchild' }]
      )
      const projects =
        await sql`SELECT id, name, owner_id, archived_at::text FROM project ORDER BY name`
      expect(
        projects.map(({ name, owner_id, archived_at }) => ({ name, owner_id, archived_at }))
      ).toEqual([
        { name: 'Archive - Project', owner_id: 'owner', archived_at: '2025-02-01 00:00:00' },
        { name: 'Detached - Project', owner_id: 'owner', archived_at: null },
        { name: 'Keep name', owner_id: 'owner', archived_at: null },
      ])
      await prepareAndEnforce(sql)
      expect(
        await sql`SELECT id, name, owner_id, archived_at::text FROM project ORDER BY name`
      ).toEqual(projects)
    })
  })

  it('keeps committed families on conflict and resumes without duplicating Projects after remediation', async () => {
    await database(async (sql) => {
      await sql`INSERT INTO workspace (id, name, owner_id, organization_id, forked_from_workspace_id) VALUES
        ('a-good', 'Good', 'owner', NULL, NULL),
        ('b-root', 'Root', 'owner', 'org', NULL),
        ('b-child', 'Child', 'owner', NULL, 'b-root')`
      await expect(prepareAndEnforce(sql)).rejects.toSatisfy(
        (error: unknown) => getPostgresErrorCode(error) === '55000'
      )
      const committed =
        await sql`SELECT project_id FROM workspace WHERE id = 'a-good' AND project_id IS NOT NULL`
      expect(committed).toHaveLength(1)
      expect(
        await sql`SELECT 1 FROM workspace WHERE id LIKE 'b-%' AND project_id IS NOT NULL`
      ).toHaveLength(0)
      expect(
        await sql`SELECT 1 FROM pg_constraint WHERE conname = 'workspace_fork_project_fk'`
      ).toHaveLength(0)
      await sql`UPDATE workspace SET organization_id = 'org' WHERE id = 'b-child'`
      await prepareAndEnforce(sql)
      expect(
        await sql`SELECT project_id FROM workspace WHERE id = 'a-good' AND project_id IS NOT NULL`
      ).toEqual(committed)
      expect(await sql`SELECT 1 FROM project`).toHaveLength(2)
      expect(await sql`SELECT 1 FROM workspace WHERE project_id IS NOT NULL`).toHaveLength(3)
    })
  })

  it('defers a locked family, commits unrelated work and detects a new fork before replay', async () => {
    await database(async (sql) => {
      await sql`INSERT INTO workspace (id,name,owner_id) VALUES ('a-free','Free','owner'),('b-busy','Busy','owner')`
      const manifest = await discoverProjectBackfill(sql, 'fixture')
      const held = createDeferred<void>()
      const release = createDeferred<void>()
      const writer = sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock_shared(hashtextextended('project-backfill:b-busy',0))`
        held.resolve()
        await release.promise
        await tx`INSERT INTO workspace (id,name,owner_id,forked_from_workspace_id) VALUES ('child','Child','owner','b-busy')`
      })
      await held.promise
      try {
        await expect(assignProjectBackfillBatch(sql, [manifest.families[1]])).rejects.toThrow(
          'busy'
        )
        expect(await assignProjectBackfillBatch(sql, [manifest.families[0]])).toMatchObject({
          assigned: 1,
        })
        await sql.begin(async (tx) => {
          await tx`SET LOCAL lock_timeout = '100ms'`
          await tx`SELECT pg_advisory_xact_lock_shared(hashtextextended('project-backfill:a-free',0))`
          await tx`UPDATE workspace SET name = 'Live edit' WHERE id = 'a-free'`
        })
      } finally {
        release.resolve()
        await writer
      }
      await expect(assignProjectBackfillBatch(sql, [manifest.families[1]])).rejects.toThrow(
        'gained descendants'
      )
      expect(await sql`SELECT id FROM workspace WHERE project_id IS NULL`).toHaveLength(2)
      await prepareAndEnforce(sql)
      expect(
        await sql`SELECT DISTINCT project_id FROM workspace WHERE id IN ('b-busy','child')`
      ).toHaveLength(1)
    })
  })

  it.each(['cycle', 'assigned-cycle', 'split', 'oversized'] as const)(
    'refuses %s legacy data without silently changing existing assignments',
    async (scenario) => {
      await database(async (sql) => {
        await sql`INSERT INTO workspace (id, name, owner_id, forked_from_workspace_id) VALUES ('root', 'Root', 'owner', NULL), ('child', 'Child', 'owner', 'root')`
        if (scenario === 'cycle' || scenario === 'assigned-cycle') {
          if (scenario === 'assigned-cycle') {
            await sql`INSERT INTO project (id, name, owner_id) VALUES ('existing', 'Existing', 'owner')`
            await sql`INSERT INTO project_workspace (project_id, workspace_id) VALUES ('existing', 'root'), ('existing', 'child')`
          }
          await sql`UPDATE workspace SET forked_from_workspace_id = 'child' WHERE id = 'root'`
        } else if (scenario === 'oversized') {
          await sql`INSERT INTO workspace (id, name, owner_id, forked_from_workspace_id) SELECT 'extra-' || n, 'Extra', 'owner', 'root' FROM generate_series(1, 1000) n`
        } else {
          await sql`INSERT INTO project (id, name, owner_id) VALUES ('existing', 'Existing', 'owner')`
          await sql`INSERT INTO project_workspace (project_id, workspace_id) VALUES ('existing', 'root')`
          if (scenario === 'split') {
            await sql`INSERT INTO project (id, name, owner_id) VALUES ('second', 'Second', 'owner')`
            await sql`INSERT INTO project_workspace (project_id, workspace_id) VALUES ('second', 'child')`
          }
        }
        const before = await sql`SELECT w.id, coalesce(w.project_id, pw.project_id) AS project_id
          FROM workspace w LEFT JOIN project_workspace pw ON pw.workspace_id = w.id ORDER BY w.id`
        if (scenario === 'split') {
          expect(await discoverProjectBackfill(sql, 'fixture')).toMatchObject({
            conflicts: [{ id: 'root', reason: 'Fork family spans Projects' }],
          })
        }
        await expect(prepareAndEnforce(sql)).rejects.toSatisfy(
          (error: unknown) =>
            getPostgresErrorCode(error) === (scenario === 'oversized' ? '54000' : '55000')
        )
        expect(
          await sql`SELECT w.id, coalesce(w.project_id, pw.project_id) AS project_id
          FROM workspace w LEFT JOIN project_workspace pw ON pw.workspace_id = w.id ORDER BY w.id`
        ).toEqual(before)
      })
    }
  )

  it('backfills a representative multi-family dataset through independently committed batches', async () => {
    await database(async (sql) => {
      await sql`INSERT INTO workspace (id, name, owner_id) SELECT 'root-' || n, 'Environment ' || n, 'owner' FROM generate_series(1, 100) n`
      await sql`INSERT INTO workspace (id, name, owner_id, forked_from_workspace_id)
        SELECT 'child-' || r || '-' || n, 'Child', 'owner', 'root-' || r FROM generate_series(1, 100) r CROSS JOIN generate_series(1, 20) n`
      await prepareAndEnforce(sql)
      expect((await sql`SELECT count(*)::int AS count FROM project`)[0].count).toBe(100)
      expect(
        (await sql`SELECT count(*)::int AS count FROM workspace WHERE project_id IS NOT NULL`)[0]
          .count
      ).toBe(2100)
      expect(
        await sql`SELECT project_id FROM workspace GROUP BY project_id HAVING count(*) <> 21`
      ).toHaveLength(0)
    })
  })
  it.each(['separate-roots', 'large-family'] as const)(
    'preserves a complete existing Project with %s without putting it through legacy assignment',
    async (shape) => {
      await database(async (sql) => {
        await sql`INSERT INTO project (id, name, owner_id) VALUES ('existing', 'Keep this Project', 'owner')`
        await sql`INSERT INTO workspace (id, name, owner_id) VALUES ('root', 'Root', 'owner')`
        const count = shape === 'large-family' ? 1001 : 150
        await sql`INSERT INTO workspace (id, name, owner_id, forked_from_workspace_id)
          SELECT 'other-' || n, 'Other', 'owner', ${shape === 'large-family' ? 'root' : null} FROM generate_series(1, ${count}) n`
        await sql`UPDATE workspace SET project_id = 'existing'`
        await sql`INSERT INTO project_workspace (project_id, workspace_id) SELECT 'existing', id FROM workspace`
        await prepareAndEnforce(sql)
        expect(await sql`SELECT id, name FROM project`).toEqual([
          { id: 'existing', name: 'Keep this Project' },
        ])
        expect(
          (await sql`SELECT count(*)::int AS count FROM workspace WHERE project_id IS NOT NULL`)[0]
            .count
        ).toBe(count + 1)
        expect(
          (await sql`SELECT count(*)::int AS count FROM workspace WHERE project_id = 'existing'`)[0]
            .count
        ).toBe(count + 1)
        await prepareAndEnforce(sql)
        expect(await sql`SELECT id, name FROM project`).toEqual([
          { id: 'existing', name: 'Keep this Project' },
        ])
      })
    }
  )
})
