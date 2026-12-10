import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  assignProjectBackfillBatch,
  discoverProjectBackfill,
  projectBackfillDatabaseId,
  verifyProjectBackfill,
} from '@sim/db/maintenance/project-backfill'
import journal from '@sim/db/migrations/meta/_journal.json'
import { runScriptMigrations, scriptMigrations } from '@sim/db/script-migrations'
import {
  applyMigration,
  constraintFailure,
  database,
  expansion,
  migration,
  prepareAndEnforce,
  runRegisteredProjectMigration,
  seed,
} from '@sim/db/scripts/project-contract.test-helpers'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import { describe, expect, it } from 'vitest'

describe('Project expand/backfill/contract against PostgreSQL', () => {
  it('keeps operator discovery, assignment and verification on public under a shadow URL search path', async () => {
    await database(async (sql, url) => {
      const directory = await mkdtemp(join(tmpdir(), 'project-operator-shadow-'))
      const manifest = join(directory, 'manifest.json')
      const report = join(directory, 'report.json')
      const scopedUrl = new URL(url)
      scopedUrl.searchParams.set('search_path', 'shadow,public')
      const run = (command: string) =>
        promisify(execFile)(
          'bun',
          [
            '--no-env-file',
            'scripts/backfill-projects.ts',
            command,
            '--manifest',
            manifest,
            ...(command === 'plan'
              ? []
              : ['--report', report, '--ack-release-drained', '--pause-ms', '1']),
          ],
          {
            cwd: new URL('../../../apps/sim/', import.meta.url),
            env: { ...process.env, MIGRATION_DATABASE_URL: scopedUrl.toString() },
            timeout: 30000,
          }
        )
      try {
        await sql`INSERT INTO workspace (id,name,owner_id) VALUES ('public-env','Public','owner')`
        await sql`CREATE SCHEMA shadow`
        for (const name of [
          'workspace',
          'project',
          'workflow',
          'user',
          'organization',
          'project_workspace',
        ]) {
          await sql`CREATE TABLE ${sql(`shadow.${name}`)} (LIKE ${sql(`public.${name}`)} INCLUDING ALL)`
        }
        await sql`INSERT INTO shadow.workspace (id,name,owner_id) VALUES ('shadow-env','Untouched','owner')`
        await run('plan')
        const plan = JSON.parse(await readFile(manifest, 'utf8'))
        expect(plan.families.map((family: { rootId: string }) => family.rootId)).toEqual([
          'public-env',
        ])
        await run('apply')
        expect(await sql`SELECT id,project_id FROM public.workspace`).toEqual([
          { id: 'public-env', project_id: expect.any(String) },
        ])
        expect(await sql`SELECT count(*)::int AS count FROM public.project`).toEqual([{ count: 1 }])
        await run('verify')
        expect(await sql`SELECT id,project_id FROM shadow.workspace`).toEqual([
          { id: 'shadow-env', project_id: null },
        ])
        expect(await sql`SELECT count(*)::int AS count FROM shadow.project`).toEqual([{ count: 0 }])
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    })
  })

  it('runs the real operator CLI read-only, resumes bounded batches and survives a lost checkpoint', async () => {
    await database(async (sql, url) => {
      const directory = await mkdtemp(join(tmpdir(), 'project-operator-test-'))
      const manifestPath = join(directory, 'manifest.json')
      const reportPath = join(directory, 'report.json')
      const run = (command: string, extra: string[] = []) =>
        promisify(execFile)(
          'bun',
          [
            '--no-env-file',
            'scripts/backfill-projects.ts',
            command,
            '--manifest',
            manifestPath,
            ...(command === 'plan' ? [] : ['--report', reportPath]),
            ...extra,
          ],
          {
            cwd: new URL('../../../apps/sim/', import.meta.url),
            env: { ...process.env, MIGRATION_DATABASE_URL: url, DATABASE_URL: url },
            timeout: 30000,
          }
        )
      try {
        await sql`INSERT INTO workspace (id,name,owner_id) SELECT lpad(n::text,3,'0'),'Env ' || n,'owner' FROM generate_series(1,101) n`
        await run('plan')
        const reviewed = await readFile(manifestPath, 'utf8')
        await expect(run('plan')).rejects.toMatchObject({ code: 1 })
        expect(await readFile(manifestPath, 'utf8')).toBe(reviewed)
        expect(await sql`SELECT id FROM project`).toHaveLength(0)
        await expect(run('apply')).rejects.toMatchObject({ code: 1 })
        await expect(
          run('apply', ['--ack-release-drained', '--max-batches', '1', '--pause-ms', '1'])
        ).rejects.toMatchObject({ code: 2 })
        const report = JSON.parse(await readFile(reportPath, 'utf8'))
        expect(report).toMatchObject({
          nextIndex: 50,
          assigned: 50,
          projectsCreated: 50,
          status: 'paused',
        })
        const mismatched = JSON.stringify({ ...report, codeHash: 'another-checkout' })
        await writeFile(reportPath, mismatched)
        await expect(run('apply', ['--ack-release-drained'])).rejects.toMatchObject({
          code: 1,
          stderr: expect.stringContaining('Report belongs to different backfill code'),
        })
        expect(await readFile(reportPath, 'utf8')).toBe(mismatched)
        expect(await sql`SELECT id FROM project`).toHaveLength(50)
        expect(await sql`SELECT id FROM workspace WHERE project_id IS NOT NULL`).toHaveLength(50)
        await writeFile(reportPath, JSON.stringify(report))
        for (const [status, exitCode] of [
          ['running', 2],
          ['paused', 2],
          ['incomplete', 2],
          ['failed', 1],
          ['complete', 0],
        ] as const) {
          const checkpoint = JSON.stringify({ ...report, status })
          await writeFile(reportPath, checkpoint)
          const statusRun = run('status')
          if (exitCode === 0) await statusRun
          else await expect(statusRun).rejects.toMatchObject({ code: exitCode })
          expect(await readFile(reportPath, 'utf8')).toBe(checkpoint)
        }
        const first =
          await sql`SELECT id,project_id FROM workspace WHERE project_id IS NOT NULL ORDER BY id`
        await rm(reportPath)
        const child = execFile(
          'bun',
          [
            '--no-env-file',
            'scripts/backfill-projects.ts',
            'apply',
            '--manifest',
            manifestPath,
            '--report',
            reportPath,
            '--ack-release-drained',
            '--pause-ms',
            '1000',
          ],
          {
            cwd: new URL('../../../apps/sim/', import.meta.url),
            env: { ...process.env, MIGRATION_DATABASE_URL: url, DATABASE_URL: url },
            timeout: 15000,
          }
        )
        const exited = once(child, 'close')
        try {
          let checkpointed = false
          for (let attempt = 0; attempt < 200; attempt++) {
            const text = await readFile(reportPath, 'utf8').catch(() => '{}')
            if (JSON.parse(text).nextIndex === 50) {
              checkpointed = true
              break
            }
            await sleep(25)
          }
          expect(checkpointed).toBe(true)
          await expect(run('apply', ['--ack-release-drained'])).rejects.toMatchObject({ code: 1 })
          child.kill('SIGTERM')
          expect((await exited)[0]).toBe(2)
          expect(JSON.parse(await readFile(reportPath, 'utf8'))).toMatchObject({
            status: 'paused',
            nextIndex: 50,
            assigned: 0,
            alreadyAssigned: 50,
          })
          expect(await sql`SELECT id FROM project`).toHaveLength(50)
        } finally {
          if (child.exitCode === null) child.kill('SIGKILL')
          await exited
        }
        await rm(reportPath)
        await run('apply', ['--ack-release-drained', '--max-batches', '4', '--pause-ms', '1'])
        expect(
          await sql`SELECT id,project_id FROM workspace WHERE id = ANY(${first.map((row) => row.id)}) ORDER BY id`
        ).toEqual(first)
        expect(await sql`SELECT id FROM project`).toHaveLength(101)
        await run('verify')
        for (const artifacts of [[], ['--manifest', manifestPath], ['--report', reportPath]]) {
          await expect(
            promisify(execFile)(
              'bun',
              ['--no-env-file', 'scripts/backfill-projects.ts', 'verify', ...artifacts],
              {
                cwd: new URL('../../../apps/sim/', import.meta.url),
                env: { ...process.env, MIGRATION_DATABASE_URL: url, DATABASE_URL: url },
                timeout: 30000,
              }
            )
          ).rejects.toMatchObject({ code: 1 })
        }
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
        manifest.databaseId = projectBackfillDatabaseId('postgres://localhost/wrong_test')
        await writeFile(manifestPath, JSON.stringify(manifest))
        await expect(run('apply', ['--ack-release-drained'])).rejects.toMatchObject({ code: 1 })
        await applyMigration(sql, migration)
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    })
  }, 60000)

  it('refuses a conflicted manifest even after its database invariants have been repaired', async () => {
    await database(async (sql, url) => {
      const directory = await mkdtemp(join(tmpdir(), 'project-conflict-verify-test-'))
      const run = (command: string, plan: string) =>
        promisify(execFile)(
          'bun',
          [
            '--no-env-file',
            'scripts/backfill-projects.ts',
            command,
            '--manifest',
            join(directory, `${plan}-manifest.json`),
            '--report',
            join(directory, `${plan}-report.json`),
            '--ack-release-drained',
          ],
          {
            cwd: new URL('../../../apps/sim/', import.meta.url),
            env: { ...process.env, MIGRATION_DATABASE_URL: url },
            timeout: 15000,
          }
        )
      try {
        await sql`INSERT INTO "user" VALUES ('other-owner')`
        await sql`INSERT INTO workspace (id,name,owner_id) VALUES ('root','Root','owner')`
        await sql`INSERT INTO workspace (id,name,owner_id,forked_from_workspace_id)
          VALUES ('child','Child','other-owner','root')`
        await expect(run('plan', 'conflicted')).rejects.toMatchObject({ code: 2 })
        await expect(run('apply', 'conflicted')).rejects.toMatchObject({ code: 2 })
        await sql`UPDATE workspace SET owner_id = 'owner' WHERE id = 'child'`
        await run('plan', 'repaired')
        await run('apply', 'repaired')
        expect(Object.values(await verifyProjectBackfill(sql)).every((count) => count === 0)).toBe(
          true
        )
        await run('verify', 'repaired')
        await expect(run('verify', 'conflicted')).rejects.toMatchObject({ code: 2 })
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    })
  }, 30000)

  it.each([
    ['plan', 'SIGINT'],
    ['verify', 'SIGTERM'],
  ] as const)(
    'coordinates a stalled %s scan with enforcement and terminates on %s',
    async (command, signal) => {
      await database(async (sql, url) => {
        const directory = await mkdtemp(join(tmpdir(), 'project-read-cancel-test-'))
        const artifacts = [
          '--manifest',
          join(directory, 'manifest.json'),
          '--report',
          join(directory, 'report.json'),
        ]
        const options = {
          cwd: new URL('../../../apps/sim/', import.meta.url),
          env: { ...process.env, MIGRATION_DATABASE_URL: url },
          timeout: 15000,
        }
        await sql`INSERT INTO workspace (id,name,owner_id) VALUES ('root','Root','owner')`
        if (command === 'verify') {
          for (const step of ['plan', 'apply'])
            await promisify(execFile)(
              'bun',
              [
                '--no-env-file',
                'scripts/backfill-projects.ts',
                step,
                ...artifacts,
                '--ack-release-drained',
              ],
              options
            )
        }
        const files = await readdir(directory)
        const contents = await Promise.all(
          files.map((file) => readFile(join(directory, file), 'utf8'))
        )
        await sql.unsafe(`
        ALTER TABLE workspace RENAME TO workspace_fixture_source;
        CREATE FUNCTION pause_fixture_scan() RETURNS boolean LANGUAGE plpgsql AS $$
          BEGIN PERFORM pg_sleep(5); RETURN true; END $$;
        CREATE VIEW workspace AS SELECT * FROM workspace_fixture_source WHERE pause_fixture_scan();
      `)
        const child = execFile(
          'bun',
          ['--no-env-file', 'scripts/backfill-projects.ts', command, ...artifacts],
          options
        )
        const exited = once(child, 'close')
        try {
          await expect
            .poll(
              async () => {
                const [state] = await sql`SELECT count(*)::int AS waiting FROM pg_stat_activity
                WHERE datname = current_database() AND application_name = 'sim-project-backfill'
                  AND wait_event = 'PgSleep'`
                return state.waiting
              },
              { timeout: 5000, interval: 20 }
            )
            .toBe(1)
          const competing = await sql.reserve()
          try {
            const [attempt] =
              await competing`SELECT pg_try_advisory_lock(hashtextextended('sim:project-backfill-operator',0)) AS acquired`
            try {
              expect(attempt.acquired).toBe(false)
            } finally {
              if (attempt.acquired)
                await competing`SELECT pg_advisory_unlock(hashtextextended('sim:project-backfill-operator',0))`
            }
          } finally {
            competing.release()
          }
          child.kill(signal)
          expect((await exited)[1]).toBe(signal)
          expect(await readdir(directory)).toEqual(files)
          expect(
            await Promise.all(files.map((file) => readFile(join(directory, file), 'utf8')))
          ).toEqual(contents)
        } finally {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
          await exited
          await rm(directory, { recursive: true, force: true })
        }
      })
    },
    20000
  )

  it('refuses a generated plan exceeding the artifact size limit before publishing it', async () => {
    await database(async (sql, url) => {
      const directory = await mkdtemp(join(tmpdir(), 'project-plan-size-test-'))
      try {
        await sql`INSERT INTO "user" VALUES (repeat('o',1024))`
        await sql`INSERT INTO workspace (id,name,owner_id)
          SELECT rpad('w-' || lpad(n::text,5,'0'),1024,'x'),'Large identifier fixture',repeat('o',1024)
          FROM generate_series(1,45000) n`
        await expect(
          promisify(execFile)(
            'bun',
            [
              '--no-env-file',
              'scripts/backfill-projects.ts',
              'plan',
              '--manifest',
              join(directory, 'manifest.json'),
            ],
            {
              cwd: new URL('../../../apps/sim/', import.meta.url),
              env: { ...process.env, MIGRATION_DATABASE_URL: url },
              timeout: 60000,
            }
          )
        ).rejects.toMatchObject({ code: 1 })
        expect(await readdir(directory)).toEqual([])
        expect(await sql`SELECT id FROM project`).toHaveLength(0)
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    })
  }, 90000)

  it('gives workflow creation share locks precedence and bounds a stalled batch without retaining locks', async () => {
    await database(async (sql) => {
      await sql`INSERT INTO workspace (id,name,owner_id) VALUES ('root','Root','owner')`
      const manifest = await discoverProjectBackfill(sql, 'fixture')
      const held = createDeferred<void>()
      const release = createDeferred<void>()
      const writer = sql.begin(async (tx) => {
        await tx`SELECT id FROM workspace WHERE id = 'root' FOR SHARE`
        held.resolve()
        await release.promise
        await tx`INSERT INTO workflow VALUES ('flow','root',NULL)`
      })
      await held.promise
      try {
        await expect(assignProjectBackfillBatch(sql, manifest.families)).rejects.toSatisfy(
          (error: unknown) => getPostgresErrorCode(error) === '55P03'
        )
        expect(await sql`SELECT id FROM project`).toHaveLength(0)
      } finally {
        release.resolve()
        await writer
      }
      await sql.unsafe(`CREATE FUNCTION delay_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(8); RETURN NEW; END $$;
        CREATE TRIGGER delay_fixture BEFORE INSERT ON project FOR EACH ROW EXECUTE FUNCTION delay_fixture();`)
      await expect(assignProjectBackfillBatch(sql, manifest.families)).rejects.toSatisfy(
        (error: unknown) => getPostgresErrorCode(error) === '57014'
      )
      expect(await sql`SELECT id FROM project`).toHaveLength(0)
      await sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout = '100ms'`
        await tx`SELECT pg_advisory_xact_lock_shared(hashtextextended('project-backfill:root',0))`
        await tx`UPDATE workspace SET name = 'Recovered' WHERE id = 'root'`
      })
      await sql`DROP TRIGGER delay_fixture ON project`
      await assignProjectBackfillBatch(sql, manifest.families)
      expect(await sql`SELECT name FROM project`).toEqual([{ name: 'Recovered - Project' }])
    })
  }, 10000)

  it('excludes SQL contraction and database-backed commands while preserving offline status', async () => {
    await database(async (sql, url) => {
      const directory = await mkdtemp(join(tmpdir(), 'project-command-lock-test-'))
      const manifest = join(directory, 'manifest.json')
      const report = join(directory, 'report.json')
      const concurrentPlan = join(directory, 'concurrent-plan.json')
      const run = (command: string, plan = manifest) =>
        promisify(execFile)(
          'bun',
          [
            '--no-env-file',
            'scripts/backfill-projects.ts',
            command,
            '--manifest',
            plan,
            '--report',
            report,
            '--ack-release-drained',
          ],
          {
            cwd: new URL('../../../apps/sim/', import.meta.url),
            env: { ...process.env, MIGRATION_DATABASE_URL: url },
            timeout: 15000,
          }
        )
      try {
        await run('plan')
        await run('apply')
        const connection = await sql.reserve()
        try {
          await connection`SELECT pg_advisory_lock(hashtextextended('sim:project-backfill-operator',0))`
          await expect(applyMigration(sql, migration)).rejects.toThrow(
            'preparation is still running'
          )
          const attempts = await Promise.allSettled([run('plan', concurrentPlan), run('verify')])
          expect(attempts).toMatchObject([
            { status: 'rejected', reason: { code: 1 } },
            { status: 'rejected', reason: { code: 1 } },
          ])
          await run('status')
          expect(await readdir(directory)).not.toContain('concurrent-plan.json')
          expect(await sql`SELECT to_regclass('project_workspace')::text AS name`).toEqual([
            { name: 'project_workspace' },
          ])
        } finally {
          await connection`SELECT pg_advisory_unlock(hashtextextended('sim:project-backfill-operator',0))`
          connection.release()
        }
        await run('plan', concurrentPlan)
        await run('verify')
        await applyMigration(sql, migration)
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    })
  })

  it('leaves lifecycle enforcement to the application without touching Project rows', async () => {
    await database(async (sql) => {
      await seed(sql)
      const before = await sql`SELECT id, xmin::text, updated_at FROM project`
      await sql`UPDATE workspace SET archived_at = now()`
      expect(await sql`SELECT id, xmin::text, updated_at FROM project`).toEqual(before)
      await sql`UPDATE project SET archived_at = now()`
      await sql`UPDATE workspace SET archived_at = NULL`
      await sql`INSERT INTO project (id,name,owner_id) VALUES ('empty','Empty','owner')`
      await sql`DELETE FROM workspace`
      expect(await sql`SELECT id FROM project`).toHaveLength(2)
    })
  })

  it('revalidates structural mutations after constraints switch to immediate mode', async () => {
    await database(async (sql) => {
      await seed(sql)
      await expect(
        sql.begin(async (tx) => {
          await tx`SET CONSTRAINTS ALL IMMEDIATE`
          await tx`UPDATE workspace SET organization_id = 'org' WHERE id = 'child'`
        })
      ).rejects.toSatisfy(constraintFailure)
    })
  })

  it('requires the exact expansion journal and physical column before rollout evidence can pass', async () => {
    await database(async (sql, url) => {
      const run = () =>
        promisify(execFile)('bun', ['--no-env-file', 'scripts/project-contract-required.ts'], {
          cwd: new URL('..', import.meta.url),
          env: { ...process.env, DATABASE_URL: url, MIGRATION_DATABASE_URL: url },
        })
      await expect(run()).rejects.toMatchObject({ code: 1 })
      await sql`CREATE SCHEMA drizzle`
      await sql`CREATE TABLE drizzle.__drizzle_migrations (created_at bigint)`
      const expanded = journal.entries.find((item) => item.tag === '0406_workspace_project_column')
      const entry = journal.entries.find(
        (item) => item.tag === '0411_project_membership_enforcement'
      )
      if (!expanded || !entry) throw new Error('Missing Project migration metadata')
      await sql`INSERT INTO drizzle.__drizzle_migrations VALUES (${expanded.when - 1})`
      await expect(run()).rejects.toMatchObject({ code: 1 })
      await sql`INSERT INTO drizzle.__drizzle_migrations VALUES (${expanded.when})`
      await sql`INSERT INTO workspace (id,name,owner_id) VALUES ('legacy','Legacy','owner')`
      expect((await run()).stdout.trim()).toBe('required=true')
      await sql`DELETE FROM project_membership_rollout`
      await expect(run()).rejects.toMatchObject({ code: 1 })
      await sql`INSERT INTO project_membership_rollout (id, phase) VALUES ('membership', 'connector')`
      expect((await run()).stdout.trim()).toBe('required=true')
      await sql`INSERT INTO project (id,name,owner_id) VALUES ('gate','Gate','owner')`
      await sql`UPDATE workspace SET project_id = 'gate' WHERE id = 'legacy'`
      await expect(run()).rejects.toMatchObject({ code: 1 })
      await sql`UPDATE workspace SET project_id = NULL WHERE id = 'legacy'`
      await sql`DELETE FROM project WHERE id = 'gate'`
      await sql`ALTER TABLE workspace DROP COLUMN project_id CASCADE`
      await expect(run()).rejects.toMatchObject({ code: 1 })
      await applyMigration(sql, expansion)
      expect((await run()).stdout.trim()).toBe('required=true')
      await sql`INSERT INTO drizzle.__drizzle_migrations VALUES (${entry.when})`
      expect((await run()).stdout.trim()).toBe('required=true')
      await runRegisteredProjectMigration(url)
      expect((await run()).stdout.trim()).toBe('required=false')
      await sql`DELETE FROM drizzle.__drizzle_migrations WHERE created_at = ${expanded.when}`
      await expect(run()).rejects.toMatchObject({ code: 1 })
      await sql`DROP TABLE workspace CASCADE`
      await sql`DROP SCHEMA drizzle CASCADE`
      expect((await run()).stdout.trim()).toBe('required=false')
    })
  })

  it('replays committed contraction when recording its script receipt fails', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'project-contract-runner-'))
    try {
      await mkdir(join(directory, 'meta'))
      await writeFile(join(directory, '0406_workspace_project_column.sql'), expansion)
      await writeFile(
        join(directory, '0411_project_membership_enforcement.sql'),
        await readFile(
          new URL('../migrations/0411_project_membership_enforcement.sql', import.meta.url),
          'utf8'
        )
      )
      await writeFile(
        join(directory, 'meta/_journal.json'),
        JSON.stringify({
          ...journal,
          entries: journal.entries.filter(
            (entry) =>
              entry.tag === '0406_workspace_project_column' ||
              entry.tag === '0411_project_membership_enforcement'
          ),
        })
      )
      await database(async (sql, url) => {
        const runner = postgres(url, { max: 1, onnotice: () => undefined, max_lifetime: null })
        const run = async () => {
          await migrate(drizzle(runner), { migrationsFolder: directory })
          await runScriptMigrations(
            runner,
            scriptMigrations.filter((item) => item.name === '0032_project_membership')
          )
        }
        try {
          await sql`INSERT INTO project (id,name,owner_id) VALUES ('empty','Empty','owner')`
          await expect(run()).rejects.toThrow('conflicts')
          expect(await sql`SELECT * FROM drizzle.__drizzle_migrations`).toHaveLength(2)
          expect(await sql`SELECT * FROM script_migrations`).toHaveLength(0)
          await sql`DELETE FROM project WHERE id = 'empty'`
          await sql`INSERT INTO workspace (id,name,owner_id) VALUES ('legacy','Legacy','owner')`
          await sql.unsafe(`CREATE FUNCTION reject_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
            RAISE EXCEPTION 'receipt failure'; END $$;
            CREATE TRIGGER reject_receipt BEFORE INSERT ON script_migrations FOR EACH ROW EXECUTE FUNCTION reject_receipt();`)
          await expect(run()).rejects.toThrow('receipt failure')
          expect(await sql`SELECT to_regclass('project_workspace')::text AS connector`).toEqual([
            { connector: null },
          ])
          expect(
            await sql`SELECT to_regclass('public.project_membership_rollout') AS marker`
          ).toEqual([{ marker: null }])
          expect(await sql`SELECT * FROM script_migrations`).toHaveLength(0)
          await expect(
            sql`INSERT INTO workspace (id,name,owner_id) VALUES ('bad','Bad','owner')`
          ).rejects.toSatisfy((error: unknown) => getPostgresErrorCode(error) === '23502')
          await expect(
            sql`INSERT INTO workspace (id,project_id,name,owner_id) VALUES ('missing','missing','Missing','owner')`
          ).rejects.toSatisfy((error: unknown) => getPostgresErrorCode(error) === '23503')
          const assignments = await sql`SELECT id,project_id FROM workspace ORDER BY id`
          await sql`DROP TRIGGER reject_receipt ON script_migrations`
          await run()
          await run()
          expect(await sql`SELECT * FROM drizzle.__drizzle_migrations`).toHaveLength(2)
          expect(await sql`SELECT name FROM script_migrations`).toEqual([
            { name: '0032_project_membership' },
          ])
          expect(await sql`SELECT id,project_id FROM workspace ORDER BY id`).toEqual(assignments)
          await sql`DELETE FROM workspace`
        } finally {
          await runner.end()
        }
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it.each(['workspace', 'project', 'project_workspace'] as const)(
    'fails contract DDL promptly on busy %s and releases partially acquired locks',
    async (table) => {
      await database(async (sql) => {
        const held = createDeferred<void>()
        const release = createDeferred<void>()
        const reader = sql.begin(async (tx) => {
          await tx`SELECT * FROM ${tx(table)}`
          held.resolve()
          await release.promise
        })
        await held.promise
        try {
          const started = performance.now()
          await expect(prepareAndEnforce(sql)).rejects.toSatisfy(
            (error: unknown) => getPostgresErrorCode(error) === '55P03'
          )
          expect(performance.now() - started).toBeLessThan(2000)
          await sql.begin(async (tx) => {
            await tx`SET LOCAL statement_timeout = '500ms'`
            await tx`INSERT INTO project (id, name, owner_id) VALUES ('live-project', 'Live project', 'owner')`
            await tx`INSERT INTO workspace (id, project_id, name, owner_id) VALUES ('live', 'live-project', 'Live', 'owner')`
            await tx`SELECT * FROM project`
          })
          expect(await sql`SELECT project_id FROM workspace WHERE id = 'live'`).toEqual([
            { project_id: 'live-project' },
          ])
          expect(
            await sql`SELECT project_id FROM project_workspace WHERE workspace_id = 'live'`
          ).toHaveLength(0)
        } finally {
          release.resolve()
          await reader
        }
        await prepareAndEnforce(sql)
        expect(
          await sql`SELECT id FROM workspace WHERE id = 'live' AND project_id = 'live-project'`
        ).toHaveLength(1)
      })
    }
  )
})
