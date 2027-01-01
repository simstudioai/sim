import { execFile } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const ROOT = path.resolve(import.meta.dirname, '..')
const SCRIPT = path.join(ROOT, 'scripts/check-migrations-safety.ts')

async function runAudit(
  ...args: string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('bun', ['run', SCRIPT, ...args], { cwd: ROOT })
    return { code: 0, stdout, stderr }
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string }
    return { code: failure.code ?? 1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' }
  }
}

const tempDirs: string[] = []

/** A scratch migrations directory holding the given files, by name. */
function migrationFiles(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'migration-owner-'))
  tempDirs.push(dir)
  for (const [name, sql] of Object.entries(files)) writeFileSync(path.join(dir, name), sql)
  return dir
}

/** A scratch migrations directory holding one file. */
function migrationsDir(sql: string): string {
  return migrationFiles({ '0001_seq.sql': sql })
}

const COMMIT = 'COMMIT;--> statement-breakpoint\n'

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('migration safety audit', () => {
  /**
   * The regression this guards: an unresolvable base ref made `git diff` fail, the
   * failure was read as an empty file list, and the audit printed
   * `✓ No new migrations to check` and exited 0 — green on a branch it never read.
   * CI reached that state whenever its `git fetch ... || true` swallowed a failure.
   */
  it('fails loudly when the base ref cannot be diffed', async () => {
    const { code, stderr } = await runAudit('origin/branch-that-does-not-exist')

    expect(code).toBe(1)
    expect(stderr).toContain('could not run')
    expect(stderr).not.toContain('No new migrations to check')
  }, 30_000)

  /**
   * Production keeps tables owned by an older role than the one that runs migrations, so linking a
   * new sequence to an existing table passed CI and staging and failed only the production
   * migration. Linking it to a table the same migration creates stays safe.
   */
  it('refuses ownership-dependent statements on existing tables', async () => {
    const dir = migrationsDir(
      [
        'CREATE SEQUENCE IF NOT EXISTS "public"."calls_seq";--> statement-breakpoint',
        'ALTER SEQUENCE "public"."calls_seq" OWNED BY "calls"."position";--> statement-breakpoint',
        'ALTER TABLE "calls" OWNER TO "postgres";',
      ].join('\n')
    )
    const { code, stdout, stderr } = await runAudit('--dir', dir)

    expect(code).toBe(1)
    expect(`${stdout}${stderr}`).toContain('sequence-owned-by-existing-table')
    expect(`${stdout}${stderr}`).toContain('owner-to')
  }, 30_000)

  it.each(['"jobs"', '"public"."jobs"'])(
    'allows a sequence owned by a table created in the same migration as %s',
    async (table) => {
      const dir = migrationsDir(
        [
          `CREATE TABLE ${table} ("id" text PRIMARY KEY, "position" bigint);--> statement-breakpoint`,
          'CREATE SEQUENCE IF NOT EXISTS "public"."jobs_seq";--> statement-breakpoint',
          'ALTER SEQUENCE "public"."jobs_seq" OWNED BY "jobs"."position";',
        ].join('\n')
      )
      const { code, stdout, stderr } = await runAudit('--dir', dir)

      expect(`${stdout}${stderr}`).not.toContain('sequence-owned-by-existing-table')
      expect(code).toBe(0)
    },
    30_000
  )

  it('matches a schema-qualified OWNED BY to an unqualified create in public', async () => {
    const dir = migrationsDir(
      [
        'CREATE TABLE "jobs" ("id" text PRIMARY KEY, "position" bigint);--> statement-breakpoint',
        'CREATE SEQUENCE IF NOT EXISTS "public"."jobs_seq";--> statement-breakpoint',
        'ALTER SEQUENCE "public"."jobs_seq" OWNED BY "public"."jobs"."position";',
      ].join('\n')
    )
    const { code, stdout, stderr } = await runAudit('--dir', dir)

    expect(`${stdout}${stderr}`).not.toContain('sequence-owned-by-existing-table')
    expect(code).toBe(0)
  }, 30_000)

  it.each([
    [
      'a conditional create, which may find the table already there',
      'CREATE TABLE IF NOT EXISTS "jobs" ("id" text PRIMARY KEY, "position" bigint);--> statement-breakpoint\nALTER SEQUENCE "jobs_seq" OWNED BY "jobs"."position";',
    ],
    [
      'a same-named table in another schema',
      'CREATE TABLE "archive"."jobs" ("id" text PRIMARY KEY, "position" bigint);--> statement-breakpoint\nALTER SEQUENCE "jobs_seq" OWNED BY "public"."jobs"."position";',
    ],
    [
      'an ownership change wrapped in a DO block',
      'DO $$ BEGIN\n  ALTER SEQUENCE "jobs_seq" OWNED BY "jobs"."position";\nEXCEPTION WHEN undefined_table THEN NULL;\nEND $$;',
    ],
  ])(
    'refuses OWNED BY through %s',
    async (_case, sql) => {
      const { code, stdout, stderr } = await runAudit('--dir', migrationsDir(sql))

      expect(code).toBe(1)
      expect(`${stdout}${stderr}`).toContain('sequence-owned-by-existing-table')
    },
    30_000
  )

  it('reads past an escaped quote in an escape string to an ownership change after it', async () => {
    const dir = migrationsDir(
      "DO $$ BEGIN RAISE NOTICE E'it\\'s ready'; ALTER TABLE calls OWNER TO postgres; RAISE NOTICE 'done'; END $$;"
    )
    const { code, stdout, stderr } = await runAudit('--dir', dir)

    expect(code).toBe(1)
    expect(`${stdout}${stderr}`).toContain('owner-to')
  }, 30_000)

  it('ignores ownership words inside an escape string', async () => {
    const dir = migrationsDir(
      "COMMENT ON TABLE \"jobs\" IS E'Ops\\'s note: hand owner to the support team';"
    )
    const { code, stdout, stderr } = await runAudit('--dir', dir)

    expect(`${stdout}${stderr}`).not.toContain('owner-to')
    expect(code).toBe(0)
  }, 30_000)

  it('ignores ownership words inside dollar-quoted data', async () => {
    const dir = migrationsDir(
      'COMMENT ON TABLE "jobs" IS $note$Transfer owner to the support team, OWNED BY ops.jobs.id$note$;'
    )
    const { code, stdout, stderr } = await runAudit('--dir', dir)

    expect(`${stdout}${stderr}`).not.toContain('owner-to')
    expect(`${stdout}${stderr}`).not.toContain('sequence-owned-by-existing-table')
    expect(code).toBe(0)
  }, 30_000)

  it.each([
    [
      'a DO block naming its language',
      'DO LANGUAGE plpgsql $$ BEGIN ALTER TABLE calls OWNER TO postgres; END $$;',
    ],
    [
      'a function body',
      'CREATE FUNCTION hand_over() RETURNS void AS $fn$ BEGIN ALTER TABLE calls OWNER TO postgres; END $fn$ LANGUAGE plpgsql;',
    ],
  ])(
    'refuses OWNER TO inside %s',
    async (_case, sql) => {
      const { code, stdout, stderr } = await runAudit('--dir', migrationsDir(sql))

      expect(code).toBe(1)
      expect(`${stdout}${stderr}`).toContain('owner-to')
    },
    30_000
  )

  it('refuses OWNED BY an existing table whose name differs only in case from a new quoted one', async () => {
    const dir = migrationsDir(
      [
        'CREATE TABLE "Jobs" ("id" text PRIMARY KEY, "position" bigint);--> statement-breakpoint',
        'ALTER SEQUENCE "jobs_seq" OWNED BY jobs.position;',
      ].join('\n')
    )
    const { code, stdout, stderr } = await runAudit('--dir', dir)

    expect(code).toBe(1)
    expect(`${stdout}${stderr}`).toContain('sequence-owned-by-existing-table')
  }, 30_000)

  it('does not read operations out of literals, comments, or dollar-quoted data', async () => {
    const dir = migrationsDir(
      [
        '-- Next release: ALTER TABLE "jobs" RENAME COLUMN "a" TO "b".',
        'COMMENT ON TABLE "jobs" IS $note$Then ALTER TABLE jobs DROP COLUMN old$note$;--> statement-breakpoint',
        'COMMENT ON COLUMN "jobs"."id" IS \'kept until ALTER TABLE jobs DROP COLUMN id\';',
      ].join('\n')
    )
    const { code, stdout, stderr } = await runAudit('--dir', dir)
    const output = `${stdout}${stderr}`

    expect(output).not.toContain('drop-column')
    expect(output).not.toContain('rename')
    expect(code).toBe(0)
  }, 30_000)

  it('still flags a real destructive operation', async () => {
    const dir = migrationsDir('ALTER TABLE "jobs" DROP COLUMN "old";')
    const { code, stdout, stderr } = await runAudit('--dir', dir)

    expect(code).toBe(1)
    expect(`${stdout}${stderr}`).toContain('drop-column')
  }, 30_000)

  /** Migration 0076 renames a column this way; the literal is SQL the block runs, not data. */
  it.each([
    ['rename', "DO $$ BEGIN EXECUTE 'ALTER TABLE jobs RENAME COLUMN metadata TO data'; END $$;"],
    ['owner-to', "DO $$ BEGIN EXECUTE E'ALTER TABLE jobs OWNER TO postgres'; END $$;"],
  ])(
    'reads dynamic SQL that EXECUTE runs (%s)',
    async (rule, sql) => {
      const { code, stdout, stderr } = await runAudit('--dir', migrationsDir(sql))

      expect(code).toBe(1)
      expect(`${stdout}${stderr}`).toContain(rule)
    },
    30_000
  )

  /**
   * A table created in another schema must not exempt the same-named existing table in `public`
   * from the downtime checks: its old rows still need a default for a NOT NULL column.
   */
  it('keeps checking an existing table when a same-named table is created in another schema', async () => {
    const dir = migrationsDir(
      [
        'CREATE TABLE "archive"."jobs" ("id" text PRIMARY KEY);--> statement-breakpoint',
        'ALTER TABLE "jobs" ADD COLUMN "required" text NOT NULL;',
      ].join('\n')
    )
    const { code, stdout, stderr } = await runAudit('--dir', dir)

    expect(code).toBe(1)
    expect(`${stdout}${stderr}`).toContain('add-not-null-no-default')
  }, 30_000)

  it('still skips the downtime checks for a table the migration creates', async () => {
    const dir = migrationsDir(
      [
        'CREATE TABLE "public"."jobs" ("id" text PRIMARY KEY);--> statement-breakpoint',
        'ALTER TABLE "jobs" ADD COLUMN "required" text NOT NULL;',
      ].join('\n')
    )
    const { code, stdout, stderr } = await runAudit('--dir', dir)

    expect(`${stdout}${stderr}`).not.toContain('add-not-null-no-default')
    expect(code).toBe(0)
  }, 30_000)

  it('ignores ownership words inside string literals and comments', async () => {
    const dir = migrationsDir(
      [
        '-- Hands owner to the support team in a later release.',
        'COMMENT ON TABLE "jobs" IS \'Transfer owner to the support team, OWNED BY ops.jobs.id\';',
      ].join('\n')
    )
    const { code, stdout, stderr } = await runAudit('--dir', dir)

    expect(`${stdout}${stderr}`).not.toContain('owner-to')
    expect(`${stdout}${stderr}`).not.toContain('sequence-owned-by-existing-table')
    expect(code).toBe(0)
  }, 30_000)

  it('passes against a real base ref with no new migrations', async () => {
    const repo = mkdtempSync(path.join(tmpdir(), 'migration-clean-repo-'))
    tempDirs.push(repo)
    const script = path.join(repo, 'scripts', path.basename(SCRIPT))
    mkdirSync(path.dirname(script))
    copyFileSync(SCRIPT, script)
    await execFileAsync('git', ['init', '--quiet'], { cwd: repo })
    await execFileAsync('git', ['add', 'scripts'], { cwd: repo })
    await execFileAsync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        '-c',
        'core.hooksPath=/dev/null',
        'commit',
        '--no-gpg-sign',
        '--quiet',
        '-m',
        'Fixture baseline',
      ],
      { cwd: repo }
    )
    const { stdout } = await execFileAsync('bun', ['run', script, 'HEAD'], { cwd: repo })
    expect(stdout).toContain('No new migrations to check')
  }, 30_000)

  /**
   * A `COMMIT;` ends drizzle's migration transaction, and drizzle journals a migration only after
   * its last statement, so a failed run replays that file, and every later one, from the top.
   * Migration 0540 reached a release with plain CREATE TABLE, CREATE INDEX and ADD CONSTRAINT
   * after 0539's COMMIT.
   */
  it.each([
    ['CREATE TABLE', 'CREATE TABLE "jobs" ("id" text PRIMARY KEY);', 'CREATE TABLE IF NOT EXISTS'],
    [
      'CREATE INDEX on a table the migration creates',
      'CREATE TABLE IF NOT EXISTS "jobs" ("id" text PRIMARY KEY);--> statement-breakpoint\nCREATE UNIQUE INDEX "jobs_id_idx" ON "jobs" USING btree ("id");',
      'CREATE INDEX IF NOT EXISTS',
    ],
    ['ADD COLUMN', 'ALTER TABLE "jobs" ADD COLUMN "kind" text;', 'ADD COLUMN IF NOT EXISTS'],
    [
      'ADD without COLUMN',
      'ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "note" text, ADD "kind" text;',
      'ADD COLUMN IF NOT EXISTS',
    ],
    [
      'ADD CONSTRAINT',
      'ALTER TABLE "jobs" ADD CONSTRAINT "jobs_kind_check" CHECK ("kind" <> \'\') NOT VALID;',
      'pg_constraint',
    ],
    [
      'ADD CONSTRAINT in a DO block with no guard',
      'DO $$ BEGIN\n  ALTER TABLE "jobs" ADD CONSTRAINT "jobs_kind_check" CHECK ("kind" <> \'\') NOT VALID;\nEND $$;',
      'pg_constraint',
    ],
    [
      'ADD CONSTRAINT after dropping a different one',
      'ALTER TABLE "jobs" DROP CONSTRAINT IF EXISTS "jobs_old_check";--> statement-breakpoint\nALTER TABLE "jobs" ADD CONSTRAINT "jobs_kind_check" CHECK ("kind" <> \'\') NOT VALID;',
      'pg_constraint',
    ],
    ['CREATE TYPE', "CREATE TYPE \"job_kind\" AS ENUM ('a', 'b');", 'pg_type'],
    ['CREATE DOMAIN', 'CREATE DOMAIN "job_slug" AS text CHECK (VALUE <> \'\');', 'pg_type'],
    [
      'CREATE TYPE in a DO block whose existence check guards something else',
      "DO $$ BEGIN\n  IF to_regclass('jobs') IS NULL THEN\n    RAISE NOTICE 'no jobs';\n  END IF;\n  CREATE TYPE \"job_kind\" AS ENUM ('a');\nEND $$;",
      'pg_type',
    ],
    [
      'CREATE TYPE in the ELSE branch of an existence check',
      "DO $$ BEGIN\n  IF to_regclass('jobs') IS NULL THEN\n    IF true THEN\n      RAISE NOTICE 'no jobs';\n    END IF;\n  ELSE\n    CREATE TYPE \"job_kind\" AS ENUM ('a');\n  END IF;\nEND $$;",
      'pg_type',
    ],
    [
      'an unnamed ADD PRIMARY KEY',
      'ALTER TABLE "jobs" ADD PRIMARY KEY ("id");',
      'Name the PRIMARY KEY constraint',
    ],
    [
      'CREATE TABLE after a drop that a DO block may skip',
      'DO $$ BEGIN\n  IF false THEN\n    DROP TABLE IF EXISTS "jobs";\n  END IF;\nEND $$;--> statement-breakpoint\nCREATE TABLE "jobs" ("id" text PRIMARY KEY);',
      'CREATE TABLE IF NOT EXISTS',
    ],
    [
      'a materialized view created after dropping a plain view of that name',
      'DROP VIEW IF EXISTS "job_totals";--> statement-breakpoint\nCREATE MATERIALIZED VIEW "job_totals" AS SELECT 1;',
      'CREATE MATERIALIZED VIEW IF NOT EXISTS',
    ],
    ['a type rename', 'ALTER TYPE "job_kind" RENAME TO "job_kinds";', 'old name still exists'],
    [
      'a column rename without COLUMN',
      '-- migration-safe: no release reads it\nALTER TABLE "jobs" RENAME "kind" TO "type";',
      'old name still exists',
    ],
    [
      'an index drop in a DO block',
      'DO $$ BEGIN\n  DROP INDEX "jobs_old_idx";\nEND $$;',
      'DROP INDEX IF EXISTS',
    ],
    [
      'ADD CONSTRAINT after dropping the same name on another table',
      'ALTER TABLE "runs" DROP CONSTRAINT IF EXISTS "kind_check";--> statement-breakpoint\nALTER TABLE "jobs" ADD CONSTRAINT "kind_check" CHECK ("kind" <> \'\') NOT VALID;',
      'pg_constraint',
    ],
    ['an enum ADD VALUE', 'ALTER TYPE "job_kind" ADD VALUE \'c\';', 'ADD VALUE IF NOT EXISTS'],
    ['CREATE SEQUENCE', 'CREATE SEQUENCE "jobs_seq";', 'CREATE SEQUENCE IF NOT EXISTS'],
    [
      'CREATE STATISTICS',
      'CREATE STATISTICS "jobs_stats" ON "kind", "id" FROM "jobs";',
      'CREATE STATISTICS IF NOT EXISTS',
    ],
    ['CREATE POLICY', 'CREATE POLICY "jobs_owner" ON "jobs" USING (true);', 'pg_policy'],
    [
      'CREATE FUNCTION',
      'CREATE FUNCTION "noop"() RETURNS void AS $fn$ BEGIN END $fn$ LANGUAGE plpgsql;',
      'CREATE OR REPLACE FUNCTION',
    ],
    [
      'CREATE MATERIALIZED VIEW',
      'CREATE MATERIALIZED VIEW "job_totals" AS SELECT count(*) FROM "jobs";',
      'CREATE MATERIALIZED VIEW IF NOT EXISTS',
    ],
    [
      'CREATE TRIGGER',
      'CREATE TRIGGER "jobs_touch" BEFORE UPDATE ON "jobs" FOR EACH ROW EXECUTE FUNCTION "noop"();',
      'CREATE OR REPLACE TRIGGER',
    ],
    [
      'CREATE CONSTRAINT TRIGGER',
      'CREATE CONSTRAINT TRIGGER "jobs_check" AFTER UPDATE ON "jobs" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "noop"();',
      'DROP TRIGGER IF EXISTS',
    ],
    [
      'DROP CONSTRAINT',
      '-- migration-safe: no release reads it\nALTER TABLE "jobs" DROP CONSTRAINT "jobs_kind_check";',
      'DROP CONSTRAINT IF EXISTS',
    ],
  ])(
    'refuses %s that cannot run twice after a COMMIT',
    async (_case, sql, fix) => {
      const { code, stdout, stderr } = await runAudit('--dir', migrationsDir(`${COMMIT}${sql}`))
      const output = `${stdout}${stderr}`

      expect(code).toBe(1)
      expect(output).toContain('not-replay-safe')
      expect(output).toContain(fix)
    },
    30_000
  )

  it('refuses a statement above the COMMIT, which the COMMIT commits before the file is journaled', async () => {
    const dir = migrationsDir(
      `CREATE TABLE "jobs" ("id" text PRIMARY KEY);--> statement-breakpoint\n${COMMIT}SET lock_timeout = '5s';`
    )
    const { code, stdout, stderr } = await runAudit('--dir', dir)

    expect(code).toBe(1)
    expect(`${stdout}${stderr}`).toContain('0001_seq.sql:1  [not-replay-safe]')
  }, 30_000)

  it('refuses a statement that cannot run twice after a COMMIT in an earlier migration', async () => {
    const dir = migrationFiles({
      '0001_contract.sql': `${COMMIT}DROP INDEX CONCURRENTLY IF EXISTS "jobs_old_idx";`,
      '0002_jobs.sql': 'CREATE TABLE "jobs" ("id" text PRIMARY KEY);',
    })
    const { code, stdout, stderr } = await runAudit('--dir', dir)

    expect(code).toBe(1)
    expect(`${stdout}${stderr}`).toContain('0002_jobs.sql:1  [not-replay-safe]')
    expect(`${stdout}${stderr}`).toContain('packages/db/scripts/migrate.ts')
  }, 30_000)

  /** The replay-safe forms migrations 0540 and 0541 use, and a create after `DROP … IF EXISTS`. */
  it('accepts statements written to run twice after a COMMIT', async () => {
    const sql = [
      `${COMMIT}CREATE TABLE IF NOT EXISTS "jobs" ("id" text PRIMARY KEY, "user_id" text, "kind" text, add text)`,
      'DO $$ BEGIN\n  IF NOT EXISTS (\n    SELECT 1 FROM pg_constraint WHERE conname = \'jobs_user_id_fk\' AND conrelid = \'jobs\'::regclass\n  ) THEN\n    ALTER TABLE "jobs" ADD CONSTRAINT "jobs_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "user"("id");\n  END IF;\nEND $$',
      'DO $$ BEGIN\n  CREATE TYPE "job_kind" AS ENUM (\'a\');\nEXCEPTION WHEN duplicate_object THEN null;\nEND $$',
      "DO $$ BEGIN\n  IF to_regtype('job_state') IS NULL THEN\n    CREATE TYPE \"job_state\" AS ENUM ('open');\n  END IF;\nEND $$",
      "DO $$ BEGIN\n  IF to_regtype('job_size') IS NULL THEN\n    IF to_regclass('jobs') IS NULL THEN\n      RAISE NOTICE 'no jobs';\n    END IF;\n    CREATE TYPE \"job_size\" AS ENUM ('s');\n  END IF;\nEND $$",
      "DO $$ BEGIN\n  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = 'jobs_v2') THEN\n    RAISE NOTICE 'no v2';\n  ELSIF to_regtype('job_mode') IS NULL THEN\n    PERFORM CASE WHEN true THEN 1 ELSE 0 END;\n    CREATE TYPE \"job_mode\" AS ENUM ('a');\n  END IF;\nEND $$",
      'ALTER TYPE "job_kind" ADD VALUE IF NOT EXISTS \'b\'',
      'ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "note" text',
      'CREATE INDEX IF NOT EXISTS "jobs_kind_idx" ON "jobs" USING btree ("kind")',
      'ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "rename" text',
      'CREATE SEQUENCE IF NOT EXISTS "jobs_seq"',
      'CREATE OR REPLACE FUNCTION "noop"() RETURNS void AS $fn$ BEGIN CREATE TABLE t (); END $fn$ LANGUAGE plpgsql',
      'DROP TRIGGER IF EXISTS "jobs_touch" ON "jobs"',
      'CREATE TRIGGER "jobs_touch" BEFORE UPDATE ON "jobs" FOR EACH ROW EXECUTE FUNCTION "noop"()',
      'ALTER TABLE "jobs" DROP CONSTRAINT IF EXISTS "jobs_kind_check", ADD CONSTRAINT "jobs_kind_check" CHECK ("kind" <> \'\') NOT VALID',
      'ALTER TABLE "jobs" VALIDATE CONSTRAINT "jobs_kind_check"',
      'DROP MATERIALIZED VIEW IF EXISTS "job_totals"',
      'CREATE MATERIALIZED VIEW "job_totals" AS SELECT count(*) FROM "jobs"',
      'DROP POLICY IF EXISTS "jobs_owner" ON "jobs"',
      'CREATE POLICY "jobs_owner" ON "jobs" USING (true)',
      'DROP RULE IF EXISTS "jobs_quiet" ON "jobs"',
      'CREATE RULE "jobs_quiet" AS ON INSERT TO "jobs" DO INSTEAD NOTHING',
      'DROP INDEX CONCURRENTLY IF EXISTS "jobs_old_idx"',
      '-- migration-safe: no release reads it\nALTER TABLE "jobs" DROP COLUMN IF EXISTS "legacy"',
      '-- migration-safe: no release reads it\nDROP TABLE IF EXISTS "jobs_archive";',
    ].join(';--> statement-breakpoint\n')
    const { code, stdout, stderr } = await runAudit('--dir', migrationsDir(sql))

    expect(`${stdout}${stderr}`).not.toContain('not-replay-safe')
    expect(code).toBe(0)
  }, 30_000)

  /** drizzle's own output, which the COMMIT of a later migration journals before anything can replay it. */
  it('accepts a migration before the one with the COMMIT', async () => {
    const dir = migrationFiles({
      '0001_jobs.sql': [
        'CREATE TABLE "jobs" ("id" text PRIMARY KEY, "user_id" text);',
        'ALTER TABLE "jobs" ADD CONSTRAINT "jobs_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "user"("id");',
      ].join('--> statement-breakpoint\n'),
      '0002_contract.sql': `${COMMIT}SET lock_timeout = '5s';`,
    })
    const { code, stdout, stderr } = await runAudit('--dir', dir)

    expect(`${stdout}${stderr}`).not.toContain('not-replay-safe')
    expect(code).toBe(0)
  }, 30_000)

  /** Each builds or fills data for every existing row while holding an ACCESS EXCLUSIVE lock. */
  it.each([
    [
      'constraint-builds-index',
      'ALTER TABLE "jobs" ADD CONSTRAINT "jobs_key_unique" UNIQUE("key");',
    ],
    ['constraint-builds-index', 'ALTER TABLE "jobs" ADD PRIMARY KEY ("id");'],
    ['constraint-builds-index', 'ALTER TABLE "jobs" ADD COLUMN "token" text UNIQUE;'],
    [
      'constraint-builds-index',
      'ALTER TABLE "jobs" ADD CONSTRAINT "a" UNIQUE USING INDEX "a_idx", ADD CONSTRAINT "b" UNIQUE("b");',
    ],
    [
      'add-column-rewrites-table',
      'ALTER TABLE "jobs" ADD COLUMN "ref" uuid DEFAULT gen_random_uuid() NOT NULL;',
    ],
    [
      'constraint-builds-index',
      'ALTER TABLE "jobs" ADD CONSTRAINT "jobs_no_overlap" EXCLUDE USING gist ("span" WITH &&);',
    ],
    ['add-column-rewrites-table', 'ALTER TABLE "jobs" ADD COLUMN "seq" bigserial;'],
    ['add-column-rewrites-table', 'ALTER TABLE "jobs" ADD "ref" uuid DEFAULT gen_random_uuid();'],
    [
      'add-column-rewrites-table',
      'ALTER TABLE "jobs" ADD COLUMN "n" integer GENERATED ALWAYS AS IDENTITY;',
    ],
    [
      'add-column-rewrites-table',
      'ALTER TABLE "jobs" ADD COLUMN "total" integer GENERATED ALWAYS AS ("a" + "b") STORED;',
    ],
  ])(
    'refuses %s: %s',
    async (rule, sql) => {
      const { code, stdout, stderr } = await runAudit('--dir', migrationsDir(sql))

      expect(code).toBe(1)
      expect(`${stdout}${stderr}`).toContain(`[${rule}]`)
    },
    30_000
  )

  /** A constant or stable default is stored once in the catalog, and USING INDEX reuses a built index. */
  it('accepts column and constraint changes that leave existing rows alone', async () => {
    const sql = [
      'ALTER TABLE "jobs" ADD COLUMN "created_at" timestamp DEFAULT now() NOT NULL',
      'ALTER TABLE "jobs" ADD COLUMN "state" text DEFAULT \'open\' NOT NULL',
      'ALTER TABLE "jobs" ADD COLUMN "serial" text, ALTER COLUMN "ref" SET DEFAULT gen_random_uuid()',
      'ALTER TABLE "jobs" ALTER COLUMN "n" ADD GENERATED ALWAYS AS IDENTITY',
      'ALTER TABLE "jobs" ADD serial text',
      'ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS random text',
      'ALTER TABLE "jobs" ADD CONSTRAINT "jobs_key_unique" UNIQUE USING INDEX "jobs_key_idx"',
      'CREATE TABLE "runs" ("id" text)',
      'ALTER TABLE "runs" ADD CONSTRAINT "runs_pk" PRIMARY KEY ("id"), ADD COLUMN "ref" uuid DEFAULT gen_random_uuid()',
    ].join(';--> statement-breakpoint\n')
    const { code, stdout, stderr } = await runAudit('--dir', migrationsDir(sql))

    expect(`${stdout}${stderr}`).not.toMatch(/constraint-builds-index|add-column-rewrites-table/)
    expect(code).toBe(0)
  }, 30_000)

  /**
   * PostgreSQL refuses a new enum label until the ADD VALUE commits, and drizzle runs a release's
   * migrations in one transaction up to the first COMMIT, so a use in the same or a later migration
   * fails the deploy even though a fresh CI database, past earlier COMMITs, runs it in autocommit.
   */
  it.each([
    [
      'the same migration',
      {
        '0001_state.sql': `ALTER TYPE "job_state" ADD VALUE IF NOT EXISTS 'paused';--> statement-breakpoint\nUPDATE "jobs" SET "state" = 'paused' WHERE "stalled";`,
      },
    ],
    [
      'a statement after a multi-line ADD VALUE',
      {
        '0001_state.sql': `ALTER TYPE "job_state"\n  ADD VALUE IF NOT EXISTS\n  'paused';--> statement-breakpoint\nUPDATE "jobs" SET "state" = 'paused' WHERE "stalled";`,
      },
    ],
    [
      'a text literal cast on to the enum',
      {
        '0001_state.sql': `ALTER TYPE "job_state" ADD VALUE IF NOT EXISTS 'paused';--> statement-breakpoint\nUPDATE "jobs" SET "state" = 'paused'::text::"job_state" WHERE "stalled";`,
      },
    ],
    [
      'a later migration of the same transaction',
      {
        '0001_state.sql': `ALTER TYPE "job_state" ADD VALUE IF NOT EXISTS 'paused';`,
        '0002_default.sql': `ALTER TABLE "jobs" ALTER COLUMN "state" SET DEFAULT 'paused';`,
      },
    ],
  ])(
    'refuses an enum value used in %s before it commits',
    async (_case, files) => {
      const { code, stdout, stderr } = await runAudit('--dir', migrationFiles(files))

      expect(code).toBe(1)
      expect(`${stdout}${stderr}`).toContain('[enum-value-used-before-commit]')
    },
    30_000
  )

  it('accepts an enum value used after a COMMIT, compared as text, or in another type', async () => {
    const dir = migrationFiles({
      '0001_state.sql': [
        `ALTER TYPE "job_state" ADD VALUE IF NOT EXISTS 'paused'`,
        `SELECT count(*) FROM "jobs" WHERE "state"::text = 'paused'`,
        `CREATE TYPE "run_state" AS ENUM ('paused', 'done')`,
        `-- migration-safe: a text column, never the enum\nALTER TABLE "jobs" ADD COLUMN "note" text DEFAULT 'paused'`,
      ].join(';--> statement-breakpoint\n'),
      '0002_pause.sql': `${COMMIT}UPDATE "jobs" SET "state" = 'paused' WHERE "stalled";`,
    })
    const { code, stdout, stderr } = await runAudit('--dir', dir)

    expect(`${stdout}${stderr}`).not.toContain('enum-value-used-before-commit')
    expect(code).toBe(0)
  }, 30_000)

  /**
   * NOT VALID skips the scan so the ADD is quick, but a constraint nothing validates never checks
   * the rows that existed before it, and no tooling noticed. A VALIDATE in the adding transaction holds the
   * ADD's lock for the whole scan, so it does not count.
   */
  it.each([
    ['no VALIDATE', ''],
    [
      'a VALIDATE after a BEGIN in the adding transaction',
      'BEGIN;--> statement-breakpoint\nALTER TABLE "jobs" VALIDATE CONSTRAINT "jobs_user_fk";',
    ],
    [
      'a VALIDATE in the adding transaction',
      'ALTER TABLE "jobs" VALIDATE CONSTRAINT "jobs_user_fk";',
    ],
    [
      'a VALIDATE of another constraint',
      `${COMMIT}ALTER TABLE "jobs" VALIDATE CONSTRAINT "jobs_owner_fk";`,
    ],
  ])(
    'refuses a NOT VALID constraint with %s',
    async (_case, validate) => {
      const sql = `ALTER TABLE "jobs" ADD CONSTRAINT "jobs_user_fk" FOREIGN KEY ("user_id") REFERENCES "user"("id") NOT VALID;--> statement-breakpoint\n${validate}`
      const { code, stdout, stderr } = await runAudit('--dir', migrationsDir(sql))

      expect(code).toBe(1)
      expect(`${stdout}${stderr}`).toContain('[constraint-never-validated]')
    },
    30_000
  )

  it.each([
    [
      'after a COMMIT in the same migration, as 0548 does',
      {
        '0001_fk.sql': `${COMMIT}DO $$ BEGIN\n  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_user_fk' AND conrelid = 'jobs'::regclass) THEN\n    ALTER TABLE "jobs" ADD CONSTRAINT "jobs_user_fk" FOREIGN KEY ("user_id") REFERENCES "user"("id") NOT VALID;\n  END IF;\nEND $$;--> statement-breakpoint\nALTER TABLE "jobs" VALIDATE CONSTRAINT "jobs_user_fk";`,
      },
    ],
    [
      'in a later migration after a COMMIT',
      {
        '0001_fk.sql': `ALTER TABLE "jobs" ADD CONSTRAINT "jobs_user_fk" FOREIGN KEY ("user_id") REFERENCES "user"("id") NOT VALID;`,
        '0002_validate.sql': `${COMMIT}ALTER TABLE "public"."jobs" VALIDATE CONSTRAINT "jobs_user_fk";`,
      },
    ],
    [
      'never, on a table the migration creates',
      {
        '0001_fk.sql': `CREATE TABLE "runs" ("user_id" text);--> statement-breakpoint\nALTER TABLE "runs" ADD CONSTRAINT "runs_user_fk" FOREIGN KEY ("user_id") REFERENCES "user"("id") NOT VALID;`,
      },
    ],
    [
      'never, with a reason',
      {
        '0001_fk.sql': `-- migration-safe: rows from before the fix are repaired first; SIM-0000 validates it\nALTER TABLE "jobs" ADD CONSTRAINT "jobs_user_fk" FOREIGN KEY ("user_id") REFERENCES "user"("id") NOT VALID;`,
      },
    ],
  ])(
    'accepts a NOT VALID constraint validated %s',
    async (_case, files) => {
      const { code, stdout, stderr } = await runAudit('--dir', migrationFiles(files))

      expect(`${stdout}${stderr}`).not.toContain('constraint-never-validated')
      expect(code).toBe(0)
    },
    30_000
  )
})

const GIT_IDENTITY = [
  '-c',
  'user.name=Fixture',
  '-c',
  'user.email=fixture@example.test',
  '-c',
  'core.hooksPath=/dev/null',
]

interface FixtureEntry {
  idx: number
  when: number
  tag: string
}

/** The journal drizzle-kit writes, for the given entries. */
function journal(entries: FixtureEntry[]): string {
  return JSON.stringify({
    version: '7',
    dialect: 'postgresql',
    entries: entries.map((entry) => ({ ...entry, version: '7', breakpoints: true })),
  })
}

const BASE_ENTRIES: FixtureEntry[] = [
  { idx: 0, when: 1_000, tag: '0000_jobs' },
  { idx: 1, when: 2_000, tag: '0001_runs' },
]

/**
 * A repository whose `base` branch journals two applied migrations, with `changes` (path → content,
 * or null to delete) committed on the checked-out branch.
 */
async function historyRepo(changes: Record<string, string | null>): Promise<string> {
  const repo = mkdtempSync(path.join(tmpdir(), 'migration-history-'))
  tempDirs.push(repo)
  const script = path.join(repo, 'scripts', path.basename(SCRIPT))
  const migrations = path.join(repo, 'packages/db/migrations')
  mkdirSync(path.dirname(script))
  mkdirSync(path.join(migrations, 'meta'), { recursive: true })
  copyFileSync(SCRIPT, script)
  writeFileSync(path.join(migrations, 'meta/_journal.json'), journal(BASE_ENTRIES))
  writeFileSync(path.join(migrations, '0000_jobs.sql'), 'CREATE TABLE "jobs" ("id" text);')
  writeFileSync(path.join(migrations, '0001_runs.sql'), 'CREATE TABLE "runs" ("id" text);')
  const git = (...args: string[]) => execFileAsync('git', args, { cwd: repo })
  await git('init', '--quiet')
  await git('add', '.')
  await git(...GIT_IDENTITY, 'commit', '--no-gpg-sign', '--quiet', '-m', 'Base')
  await git('branch', 'base')
  for (const [file, content] of Object.entries(changes)) {
    if (content === null) rmSync(path.join(repo, file))
    else writeFileSync(path.join(repo, file), content)
  }
  await git('add', '-A')
  await git(...GIT_IDENTITY, 'commit', '--no-gpg-sign', '--quiet', '--allow-empty', '-m', 'Change')
  return repo
}

/**
 * Moves the `base` branch to a commit with no history in common with the checked-out branch, as a
 * shallow CI clone sees a base that moved on: its tree is the original base's plus `changes`.
 */
async function moveBaseAhead(repo: string, changes: Record<string, string>): Promise<void> {
  const git = (...args: string[]) => execFileAsync('git', args, { cwd: repo })
  await git('read-tree', 'base')
  for (const [file, content] of Object.entries(changes)) {
    writeFileSync(path.join(repo, file), content)
    await git('add', '--', file)
  }
  const { stdout: tree } = await git('write-tree')
  const { stdout: commit } = await git(
    ...GIT_IDENTITY,
    'commit-tree',
    '--no-gpg-sign',
    '-m',
    'Moved base',
    tree.trim()
  )
  await git('branch', '--force', 'base', commit.trim())
  await git('read-tree', 'HEAD')
  await git('checkout-index', '--all', '--force')
  await git('clean', '--force', '--quiet', '--', 'packages/db/migrations')
}

async function runHistoryAudit(
  repo: string,
  ...flags: string[]
): Promise<{ code: number; output: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      'bun',
      ['run', path.join(repo, 'scripts', path.basename(SCRIPT)), 'base', ...flags],
      { cwd: repo }
    )
    return { code: 0, output: `${stdout}${stderr}` }
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string }
    return { code: failure.code ?? 1, output: `${failure.stdout ?? ''}${failure.stderr ?? ''}` }
  }
}

const JOURNAL_PATH = 'packages/db/migrations/meta/_journal.json'
const MOVED = '--base-may-have-moved'

describe('migration history audit', () => {
  it('accepts a new migration journaled after the last one', async () => {
    const repo = await historyRepo({
      [JOURNAL_PATH]: journal([...BASE_ENTRIES, { idx: 2, when: 3_000, tag: '0002_steps' }]),
      'packages/db/migrations/0002_steps.sql': 'CREATE TABLE "steps" ("id" text);',
    })
    const { code, output } = await runHistoryAudit(repo)

    expect(output).not.toMatch(/journal-|applied-migration-edited/)
    expect(code).toBe(0)
  }, 30_000)

  /**
   * drizzle applies a migration only when its `when` is above the newest applied row, so a
   * migration renumbered after another merged, keeping its older generation time, is skipped on
   * every existing database while fresh ones run it.
   */
  it('refuses a new entry whose when is not above the one before it', async () => {
    const repo = await historyRepo({
      [JOURNAL_PATH]: journal([...BASE_ENTRIES, { idx: 2, when: 1_500, tag: '0002_steps' }]),
      'packages/db/migrations/0002_steps.sql': 'CREATE TABLE "steps" ("id" text);',
    })
    const { code, output } = await runHistoryAudit(repo)

    expect(code).toBe(1)
    expect(output).toContain('[journal-when-order]')
  }, 30_000)

  it.each([
    [
      'an entry whose tag does not start with its idx',
      [{ idx: 2, when: 3_000, tag: '0003_steps' }],
      '0003_steps.sql',
      'journal-tag-mismatch',
    ],
    ['a migration file no entry names', [], '0002_steps.sql', 'journal-missing-entry'],
    [
      'an entry with no migration file',
      [{ idx: 2, when: 3_000, tag: '0002_steps' }],
      '0002_other.sql',
      'journal-missing-file',
    ],
    [
      'an applied migration journaled again',
      [{ idx: 1, when: 3_000, tag: '0001_runs' }],
      '0001_runs.sql',
      'journal-duplicate-tag',
    ],
  ])(
    'refuses %s',
    async (_case, added, file, rule) => {
      const repo = await historyRepo({
        [JOURNAL_PATH]: journal([...BASE_ENTRIES, ...added]),
        [`packages/db/migrations/${file}`]: 'CREATE TABLE "steps" ("id" text);',
      })
      const { code, output } = await runHistoryAudit(repo)

      expect(code).toBe(1)
      expect(output).toContain(`[${rule}]`)
    },
    30_000
  )

  /** drizzle never compares hashes, so the edit reaches fresh databases only (as 0219's did). */
  it.each([
    ['edited', 'CREATE TABLE IF NOT EXISTS "runs" ("id" text, "state" text);'],
    ['deleted', null],
  ])(
    'refuses an applied migration %s in place',
    async (_case, content) => {
      const repo = await historyRepo({ 'packages/db/migrations/0001_runs.sql': content })
      const { code, output } = await runHistoryAudit(repo)

      expect(code).toBe(1)
      expect(output).toContain('[applied-migration-edited]')
    },
    30_000
  )

  it('refuses deleting the journal', async () => {
    const repo = await historyRepo({ [JOURNAL_PATH]: null })
    const { code, output } = await runHistoryAudit(repo)

    expect(code).toBe(1)
    expect(output).toContain('[journal-history-changed]')
  }, 30_000)

  /**
   * A CI job re-run after its base merged a migration has the old merge commit and the base's
   * current tip, with no merge-base between them; the migration it lacks is not one it deleted.
   */
  it.each([
    ['no migration of its own', {}],
    [
      'its own migration at the same idx',
      {
        [JOURNAL_PATH]: journal([...BASE_ENTRIES, { idx: 2, when: 3_000, tag: '0002_steps' }]),
        'packages/db/migrations/0002_steps.sql': 'CREATE TABLE "steps" ("id" text);',
      },
    ],
  ])(
    'accepts a branch with %s behind a base tip with no merge-base',
    async (_case, changes) => {
      const repo = await historyRepo(changes)
      await moveBaseAhead(repo, {
        [JOURNAL_PATH]: journal([...BASE_ENTRIES, { idx: 2, when: 2_500, tag: '0002_other' }]),
        'packages/db/migrations/0002_other.sql': 'CREATE TABLE "other" ("id" text);',
      })
      const { code, output } = await runHistoryAudit(repo, MOVED)

      expect(output).not.toMatch(/journal-|applied-migration-edited/)
      expect(code).toBe(0)
    },
    30_000
  )

  it('still refuses a changed applied entry when the base tip is ahead with no merge-base', async () => {
    const repo = await historyRepo({
      [JOURNAL_PATH]: journal([BASE_ENTRIES[0], { ...BASE_ENTRIES[1], when: 2_500 }]),
    })
    await moveBaseAhead(repo, {
      [JOURNAL_PATH]: journal([...BASE_ENTRIES, { idx: 2, when: 3_000, tag: '0002_other' }]),
      'packages/db/migrations/0002_other.sql': 'CREATE TABLE "other" ("id" text);',
    })
    const { code, output } = await runHistoryAudit(repo, MOVED)

    expect(code).toBe(1)
    expect(output).toContain('[journal-history-changed]')
    expect(output).toContain("'0001_runs'")
  }, 30_000)

  /** The commit's parent still journals it, so the branch deleted it rather than fell behind. */
  it('refuses removing the last applied migration when the base tip is ahead with no merge-base', async () => {
    const repo = await historyRepo({
      [JOURNAL_PATH]: journal([BASE_ENTRIES[0]]),
      'packages/db/migrations/0001_runs.sql': null,
    })
    await moveBaseAhead(repo, {
      [JOURNAL_PATH]: journal([...BASE_ENTRIES, { idx: 2, when: 3_000, tag: '0002_other' }]),
      'packages/db/migrations/0002_other.sql': 'CREATE TABLE "other" ("id" text);',
    })
    const { code, output } = await runHistoryAudit(repo, MOVED)

    expect(code).toBe(1)
    expect(output).toContain("'0001_runs'")
    expect(output).toContain('[applied-migration-edited]')
    expect(output).not.toContain("'0002_other'")
  }, 30_000)

  /**
   * A multi-commit push whose earlier commit deleted the newest migration: the base is behind, not
   * ahead, and neither HEAD nor its parent journals the migration, so only the caller can say so.
   */
  it('refuses removing the last applied migration with no merge-base unless the base may have moved', async () => {
    const repo = await historyRepo({
      [JOURNAL_PATH]: journal([BASE_ENTRIES[0]]),
      'packages/db/migrations/0001_runs.sql': null,
    })
    await execFileAsync(
      'git',
      [...GIT_IDENTITY, 'commit', '--no-gpg-sign', '--quiet', '--allow-empty', '-m', 'Later'],
      { cwd: repo }
    )
    await moveBaseAhead(repo, {})
    const { code, output } = await runHistoryAudit(repo)

    expect(code).toBe(1)
    expect(output).toContain('[journal-history-changed]')
    expect(output).toContain('[applied-migration-edited]')
  }, 30_000)

  it('refuses removing the last applied migration when there is a merge-base', async () => {
    const repo = await historyRepo({
      [JOURNAL_PATH]: journal([BASE_ENTRIES[0]]),
      'packages/db/migrations/0001_runs.sql': null,
    })
    const { code, output } = await runHistoryAudit(repo)

    expect(code).toBe(1)
    expect(output).toContain('[journal-history-changed]')
    expect(output).toContain('[applied-migration-edited]')
  }, 30_000)

  it('refuses a changed journal entry of an applied migration', async () => {
    const repo = await historyRepo({
      [JOURNAL_PATH]: journal([BASE_ENTRIES[0], { ...BASE_ENTRIES[1], when: 2_500 }]),
    })
    const { code, output } = await runHistoryAudit(repo)

    expect(code).toBe(1)
    expect(output).toContain('[journal-history-changed]')
  }, 30_000)
})
