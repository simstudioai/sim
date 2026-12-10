import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { generateId } from '@sim/utils/id'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, expect } from 'vitest'

/**
 * The error `db:push` prints when an existing Project database has not finished script migration
 * 0032.
 */
export const REFUSAL =
  'Existing Project databases must complete the Project script migration 0032_project_membership before schema push'
const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const databaseUrl = readTestDatabaseUrl()

function databaseUrlFor(name: string): string {
  const url = new URL(databaseUrl)
  url.pathname = `/${name}`
  return url.toString()
}

/** Runs the supported `db:push --force` entrypoint, fence included, against one database. */
export function runPush(url: string, devPush: boolean) {
  const result = spawnSync('bun', ['--no-env-file', 'scripts/push.ts', '--force'], {
    cwd: packageRoot,
    env: {
      ...process.env,
      DATABASE_URL: url,
      MIGRATION_DATABASE_URL: url,
      /** The test runner's NODE_ENV silences the child loggers whose messages these tests read. */
      NODE_ENV: 'development',
      SIM_DEV_DB_PUSH: devPush ? '1' : undefined,
    },
    encoding: 'utf8',
    timeout: 120_000,
  })
  expect(result.error).toBeUndefined()
  return { status: result.status, output: result.stdout + result.stderr }
}

/**
 * Whether the `project`, `project_workspace`, and `project_membership_rollout` tables exist and
 * `workspace.project_id` is NOT NULL.
 */
export async function projectSchema(sql: Sql) {
  const [state] = await sql`SELECT
    to_regclass('public.project') IS NOT NULL AS project,
    to_regclass('public.project_workspace') IS NOT NULL AS connector,
    to_regclass('public.project_membership_rollout') IS NOT NULL AS rollout,
    (SELECT attnotnull FROM pg_attribute WHERE attrelid = 'public.workspace'::regclass
      AND attname = 'project_id' AND NOT attisdropped) AS required`
  return state
}

const template = `project_push_template_test_${generateId().replaceAll('-', '')}`
let admin: Sql

/**
 * Registers the hooks that build this test file's pre-Project template database once (one full
 * schema push) and drop it after all tests.
 */
export function registerPreProjectTemplate() {
  beforeAll(async () => {
    admin = postgres(databaseUrl, { max: 1, onnotice: () => undefined })
    await admin.unsafe(`CREATE DATABASE "${template}"`)
    const sql = postgres(databaseUrlFor(template), { max: 1, onnotice: () => undefined })
    try {
      for (const extension of ['vector', 'btree_gin', 'pg_trgm']) {
        await sql`CREATE EXTENSION IF NOT EXISTS ${sql(extension)}`
      }
      const fresh = runPush(databaseUrlFor(template), true)
      expect(fresh.status, fresh.output).toBe(0)
      /** Removes every Project object so the template matches a push-managed schema from before Projects. */
      await sql.unsafe(`
        DROP TABLE project CASCADE;
        ALTER TABLE workspace DROP COLUMN project_id CASCADE, DROP COLUMN organization_scope_key CASCADE;
        ALTER TABLE folder DROP COLUMN project_id CASCADE;
        ALTER TABLE workspace_files DROP COLUMN project_id CASCADE;
        DELETE FROM script_migrations WHERE name = '0032_project_membership';
      `)
    } finally {
      await sql.end()
    }
  }, 180_000)

  afterAll(async () => {
    if (!admin) return
    await admin.unsafe(`DROP DATABASE IF EXISTS "${template}" WITH (FORCE)`)
    await admin.end()
  })
}

/** Copies the pre-Project template with seeded tenants into a database owned by one test. */
export async function preProjectDatabase(run: (sql: Sql, url: string) => Promise<void>) {
  const name = `project_push_test_${generateId().replaceAll('-', '')}`
  await admin.unsafe(`CREATE DATABASE "${name}" TEMPLATE "${template}"`)
  const url = databaseUrlFor(name)
  const sql = postgres(url, { max: 2, onnotice: () => undefined })
  try {
    await sql.unsafe(`
      INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES
        ('owner', 'Owner', 'owner@example.test', true, now(), now()),
        ('member', 'Member', 'member@example.test', true, now(), now());
      INSERT INTO organization (id, name, slug) VALUES ('org', 'Org', 'org');
      INSERT INTO workspace (id, name, owner_id, billed_account_user_id, organization_id, forked_from_workspace_id, archived_at) VALUES
        ('personal', 'Personal', 'owner', 'owner', NULL, NULL, NULL),
        ('team', 'Team', 'owner', 'owner', 'org', NULL, NULL),
        ('team-fork', 'Team fork', 'member', 'owner', 'org', 'team', NULL),
        ('retired', 'Retired', 'member', 'member', NULL, NULL, '2026-01-01');
      INSERT INTO folder (id, resource_type, name, user_id, workspace_id) VALUES
        ('folder', 'workflow', 'Folder', 'owner', 'team');
    `)
    await run(sql, url)
  } finally {
    await sql.end({ timeout: 2 })
    await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
  }
}

/**
 * Asserts the bootstrap gave every workspace a project (forks share their parent's, archived
 * workspaces an archived one), installed the validated constraints, and recorded script migration
 * 0032.
 */
export async function expectBootstrapped(sql: Sql) {
  expect(await projectSchema(sql)).toEqual({
    project: true,
    connector: false,
    rollout: false,
    required: true,
  })
  const memberships = await sql<{ id: string; project_id: string; archived: boolean }[]>`
    SELECT w.id, w.project_id, p.archived_at IS NOT NULL AS archived
    FROM workspace w JOIN project p ON p.id = w.project_id ORDER BY w.id`
  expect(memberships.map(({ id, archived }) => ({ id, archived }))).toEqual([
    { id: 'personal', archived: false },
    { id: 'retired', archived: true },
    { id: 'team', archived: false },
    { id: 'team-fork', archived: false },
  ])
  const projectOf = new Map(memberships.map((row) => [row.id, row.project_id]))
  expect(projectOf.get('team-fork')).toBe(projectOf.get('team'))
  expect(new Set(projectOf.values()).size).toBe(3)
  expect(
    await sql`SELECT conname, convalidated, condeferrable FROM pg_constraint
      WHERE conrelid = 'workspace'::regclass AND conname IN ('workspace_project_id_project_id_fk',
        'workspace_project_organization_fk', 'workspace_fork_project_fk')
      ORDER BY conname`
  ).toEqual([
    { conname: 'workspace_fork_project_fk', convalidated: true, condeferrable: true },
    { conname: 'workspace_project_id_project_id_fk', convalidated: true, condeferrable: false },
    { conname: 'workspace_project_organization_fk', convalidated: true, condeferrable: true },
  ])
  expect(
    await sql`SELECT name FROM script_migrations WHERE name = '0032_project_membership'`
  ).toEqual([{ name: '0032_project_membership' }])
  await expect(
    sql`UPDATE workspace SET organization_id = NULL WHERE id = 'team-fork'`
  ).rejects.toMatchObject({ code: '23503' })
}
