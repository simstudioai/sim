import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, beforeEach, it } from 'vitest'

/** Test database the isolated schema is created in. */
export const databaseUrl = readTestDatabaseUrl()
const migrations = [
  '0358_workspace_file_content_version_precision.sql',
  '0422_file_entity_ownership.sql',
  '0423_file_folder_version_ownership.sql',
  '0425_public_share_entity_ownership.sql',
].map((name) => readFileSync(new URL(`./migrations/${name}`, import.meta.url), 'utf8'))
const checks: { name: string; status: 'passed' | 'failed'; durationMs: number; error?: string }[] =
  []
/** Registers a test that records its name, outcome, and duration in the check report. */
export function check(name: string, run: () => Promise<void>, timeout = 10_000) {
  it(
    name,
    async () => {
      const started = performance.now()
      try {
        await run()
        checks.push({ name, status: 'passed', durationMs: performance.now() - started })
      } catch (error) {
        checks.push({
          name,
          status: 'failed',
          durationMs: performance.now() - started,
          error: getErrorMessage(error),
        })
        throw error
      }
    },
    timeout
  )
}

/** Isolated schema owned by the importing test file; `sql` is assigned once its `beforeAll` runs. */
export const schemaName = `public_share_owner_${generateId().replaceAll('-', '')}`
/** Connection pinned to the isolated schema in UTC; assigned in `beforeAll`. */
export let sql: Sql
let admin: Sql

async function applyMigration(migration: string) {
  for (const statement of migration.split('--> statement-breakpoint')) {
    if (statement.trim()) await sql.unsafe(statement)
  }
}

/**
 * Polls until backend `pid` is blocked by `writerPid`; returns false if it never is within about a
 * second.
 */
export async function waitForDatabaseLock(pid: number, writerPid: number) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [state] = await sql<{ waiting: boolean }[]>`SELECT EXISTS (
      SELECT 1 FROM unnest(pg_blocking_pids(${pid})) blocker WHERE blocker = ${writerPid}
    ) AS waiting`
    if (state.waiting) return true
    await sleep(10)
  }
  return false
}

/**
 * Registers the schema lifecycle hooks: builds the fixture schema and applies the ownership
 * migrations once, reseeds owners before each test, and writes the check report to the path in
 * `reportPathEnv` after all tests.
 */
export function registerPublicShareSchema(reportPathEnv: string) {
  beforeAll(async () => {
    admin = postgres(databaseUrl, { max: 1, onnotice: () => undefined })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    sql = postgres(databaseUrl, {
      max: 3,
      onnotice: () => undefined,
      connection: { search_path: schemaName, TimeZone: 'UTC' },
    })
    await sql`CREATE TABLE "user" (id text PRIMARY KEY)`
    await sql`CREATE TABLE workspace (id text PRIMARY KEY)`
    await sql`CREATE TABLE organization (id text PRIMARY KEY)`
    await sql`CREATE TABLE project (
      id text PRIMARY KEY, name text NOT NULL DEFAULT 'Project',
      owner_id text NOT NULL DEFAULT 'user-b' REFERENCES "user"(id) ON DELETE RESTRICT,
      updated_at timestamp NOT NULL DEFAULT '2026-10-03 01:02:03.456'
    )`
    await sql`CREATE TABLE folder (
      id text PRIMARY KEY, name text NOT NULL,
      user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
      workspace_id text NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
      resource_type text NOT NULL DEFAULT 'workflow',
      parent_id text REFERENCES folder(id) ON DELETE SET NULL,
      deleted_at timestamp
    )`
    await sql`CREATE UNIQUE INDEX folder_workspace_resource_parent_name_active_unique
      ON folder(workspace_id, resource_type, coalesce(parent_id, ''), name)
      WHERE deleted_at IS NULL`
    await sql`CREATE TABLE workspace_files (
      id text PRIMARY KEY, context text NOT NULL,
      user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
      workspace_id text REFERENCES workspace(id) ON DELETE CASCADE,
      organization_id text REFERENCES organization(id) ON DELETE CASCADE,
      folder_id text REFERENCES folder(id) ON DELETE SET NULL,
      chat_id text, original_name text NOT NULL DEFAULT 'document.md',
      key text NOT NULL DEFAULT 'unchanged-object-key', deleted_at timestamp,
      content_updated_at timestamp NOT NULL DEFAULT '2026-10-03 01:02:03.456',
      secret_provenance_version integer DEFAULT 1
    )`
    await sql`CREATE UNIQUE INDEX workspace_files_workspace_folder_name_active_unique
      ON workspace_files(workspace_id, coalesce(folder_id, ''), original_name)
      WHERE deleted_at IS NULL AND context = 'workspace'`
    await sql`CREATE TABLE workspace_file_version (
      id text PRIMARY KEY, file_id text NOT NULL REFERENCES workspace_files(id) ON DELETE CASCADE,
      workspace_id text NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
      version integer NOT NULL DEFAULT 1, key text NOT NULL DEFAULT 'unchanged-version-key',
      author_user_ids text[] NOT NULL DEFAULT '{}'::text[], UNIQUE(file_id, version)
    )`
    await sql`CREATE TABLE public_share (
      id text PRIMARY KEY, resource_type text NOT NULL, resource_id text NOT NULL,
      workspace_id text NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
      created_by text REFERENCES "user"(id) ON DELETE SET NULL,
      token text NOT NULL UNIQUE, is_active boolean NOT NULL DEFAULT true,
      auth_type text NOT NULL DEFAULT 'password', password text DEFAULT 'fixture-hash',
      allowed_emails json DEFAULT '["reader@example.test"]',
      updated_at timestamp NOT NULL DEFAULT '2026-10-03 01:02:03.456',
      UNIQUE(resource_type, resource_id)
    )`
    const provenanceMigration = readFileSync(
      new URL('./migrations/0283_military_fabian_cortez.sql', import.meta.url),
      'utf8'
    )
    for (const statement of provenanceMigration.split('--> statement-breakpoint')) {
      if (
        statement.includes('CREATE OR REPLACE FUNCTION "demote_secret_provenance_version"') ||
        statement.includes('CREATE TRIGGER "workspace_files_secret_provenance_demote"')
      ) {
        await sql.unsafe(statement)
      }
    }
    await sql`CREATE TABLE workspace_file_secret_provenance (file_id text PRIMARY KEY, content_updated_at timestamp NOT NULL)`
    for (const migration of migrations) await applyMigration(migration)
    await sql`CREATE TABLE script_migrations (name text PRIMARY KEY, applied_at timestamptz DEFAULT now())`
  })

  beforeEach(async () => {
    await sql`TRUNCATE script_migrations, workspace_file_secret_provenance, public_share, workspace_file_version, workspace_files, folder, project, workspace, organization, "user"`
    await sql`INSERT INTO "user" VALUES ('user-a'), ('user-b')`
    await sql`INSERT INTO workspace VALUES ('workspace-a'), ('workspace-b'), ('same-id')`
    await sql`INSERT INTO organization VALUES ('organization-a')`
    await sql`INSERT INTO project (id) VALUES ('project-a'), ('project-b'), ('same-id')`
  })

  afterAll(async () => {
    try {
      await sql?.end({ timeout: 1 })
      await admin?.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
    } finally {
      await admin?.end({ timeout: 1 })
      const reportPath = process.env[reportPathEnv]
      if (reportPath) {
        await mkdir(dirname(reportPath), { recursive: true })
        await writeFile(reportPath, JSON.stringify({ checks }, null, 2))
      }
    }
  })
}

/** Inserts a file named `id` uploaded by `user-a`, owned by a project or workspace. */
export async function file(
  id = 'file',
  owner = 'project-a',
  kind: 'project' | 'workspace' = 'project'
) {
  await sql`INSERT INTO workspace_files (id, context, user_id, workspace_id, project_id, original_name)
    VALUES (${id}, ${kind}, 'user-a', ${kind === 'workspace' ? owner : null}, ${kind === 'project' ? owner : null}, ${id})`
}

/**
 * Seeds 1,001 legacy workspace files, most soft-deleted, each with a file share (every other one
 * active) inserted with the entity-binding trigger off.
 */
export async function seedLegacyFileShares() {
  await sql`INSERT INTO workspace_files (id, context, user_id, workspace_id, original_name, deleted_at)
    SELECT 'file-' || lpad(n::text, 4, '0'), 'workspace', 'user-a', 'workspace-a',
      'file-' || n, CASE WHEN n % 10 = 0 THEN NULL ELSE timestamp '2026-10-01 01:02:03.456' END
    FROM generate_series(1, 1001) n`
  await sql`ALTER TABLE public_share DISABLE TRIGGER public_share_entity_binding`
  try {
    await sql`INSERT INTO public_share (id, resource_type, resource_id, workspace_id, token, is_active)
      SELECT 'share-' || lpad(n::text, 4, '0'), 'file', 'file-' || lpad(n::text, 4, '0'),
        'workspace-a', 'token-' || n, n % 2 = 0 FROM generate_series(1, 1001) n`
  } finally {
    await sql`ALTER TABLE public_share ENABLE TRIGGER public_share_entity_binding`
  }
}

/**
 * MD5 digests of the seeded shares (minus their entity columns) and files, to prove a backfill
 * changed nothing else.
 */
export async function retainedFileShareState() {
  return sql`SELECT
    (SELECT md5(string_agg((to_jsonb(s) - 'entity_type' - 'entity_id')::text, '' ORDER BY id))
      FROM public_share s WHERE id LIKE 'share-%') AS shares,
    (SELECT md5(string_agg(to_jsonb(f)::text, '' ORDER BY id))
      FROM workspace_files f WHERE id LIKE 'file-%') AS files`
}

/** How many shares are bound to their own workspace as the owning entity. */
export async function committedShareCount() {
  const [row] = await sql<{ count: number }[]>`SELECT count(*)::integer AS count
    FROM public_share WHERE entity_type = 'workspace' AND entity_id = workspace_id`
  return row.count
}
