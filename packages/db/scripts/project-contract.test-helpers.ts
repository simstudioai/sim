import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assignProjectBackfillBatch,
  discoverProjectBackfill,
  type ProjectGroupingReview,
  projectBackfillDatabaseId,
} from '@sim/db/maintenance/project-backfill'
import { runScriptMigrations, scriptMigrations } from '@sim/db/script-migrations'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import postgres, { type Sql } from 'postgres'
import { vi } from 'vitest'

/** SQL of the project membership contract migration (`maintenance/project-membership.sql`). */
export const migration = await readFile(
  new URL('../maintenance/project-membership.sql', import.meta.url),
  'utf8'
)

/** SQL of the 0406 migration that adds the workspace project column. */
export const expansion = await readFile(
  new URL('../migrations/0406_workspace_project_column.sql', import.meta.url),
  'utf8'
)

/**
 * Runs `run` against a throwaway database holding minimal user, organization, workspace, and
 * workflow tables, the project foundation, and the 0406 expansion in the column phase; drops it
 * afterwards.
 */
export async function database(run: (sql: Sql, url: string) => Promise<void>) {
  const admin = postgres(readTestDatabaseUrl(), { max: 1 })
  const name = `project_contract_test_${generateId().replaceAll('-', '')}`
  const url = new URL(readTestDatabaseUrl())
  url.pathname = `/${name}`
  await admin.unsafe(`CREATE DATABASE "${name}"`)
  const sql = postgres(url.toString(), { max: 4, onnotice: () => undefined })
  try {
    await sql.unsafe(`
      CREATE TABLE "user" (id text PRIMARY KEY);
      CREATE TABLE organization (id text PRIMARY KEY);
      CREATE TABLE workspace (id text PRIMARY KEY, name text NOT NULL, owner_id text NOT NULL,
        organization_id text, archived_at timestamp, forked_from_workspace_id text REFERENCES workspace(id) ON DELETE SET NULL);
      CREATE INDEX workspace_parent_idx ON workspace(forked_from_workspace_id);
      CREATE TABLE workflow (id text PRIMARY KEY, workspace_id text REFERENCES workspace(id) ON DELETE CASCADE, archived_at timestamp);
      INSERT INTO "user" VALUES ('owner'); INSERT INTO organization VALUES ('org');
    `)
    await sql.unsafe(
      await readFile(new URL('../migrations/0394_project_foundation.sql', import.meta.url), 'utf8')
    )
    await applyMigration(sql, expansion)
    /** These reconciliation fixtures model the already committed column-authority phase. */
    await sql`UPDATE project_membership_rollout SET phase = 'column' WHERE id = 'membership'`
    await run(sql, url.toString())
  } finally {
    await sql.end({ timeout: 2 })
    await admin.unsafe(`DROP DATABASE "${name}" WITH (FORCE)`)
    await admin.end()
  }
}

/**
 * Runs a migration's statements in order on one reserved connection, rolling back on failure and
 * always releasing the backfill operator advisory lock.
 */
export async function applyMigration(sql: Sql, source: string) {
  const reserved = await sql.reserve()
  try {
    for (const statement of source.split('--> statement-breakpoint')) {
      await reserved.unsafe(statement)
    }
  } catch (error) {
    if (!['25P03', '25P04', 'CONNECTION_CLOSED'].includes(getPostgresErrorCode(error) ?? '')) {
      await reserved.unsafe('ROLLBACK')
    }
    throw error
  } finally {
    await reserved
      .unsafe("SELECT pg_advisory_unlock(hashtextextended('sim:project-backfill-operator',0))")
      .catch(() => undefined)
    reserved.release()
  }
}

/**
 * Discovers and assigns every project backfill family; throws with code `54000` (oversized) or
 * `55000` on the first conflict.
 */
export async function prepare(sql: Sql) {
  const manifest = await discoverProjectBackfill(sql, 'fixture')
  for (const family of manifest.families) await assignProjectBackfillBatch(sql, [family])
  if (manifest.conflicts.length)
    throw Object.assign(new Error(manifest.conflicts[0].reason), {
      code: manifest.conflicts[0].reason.includes('oversized') ? '54000' : '55000',
    })
}

/** Runs the backfill, then applies the membership contract migration. */
export async function prepareAndEnforce(sql: Sql) {
  await prepare(sql)
  await applyMigration(sql, migration)
}

/**
 * Runs only the registered `0032_project_membership` script migration against `url`, with `reviews`
 * written as the review manifest when given; restores the env it changed.
 */
export async function runRegisteredProjectMigration(
  url: string,
  reviews?: ProjectGroupingReview[],
  onQuery?: (query: string) => void
) {
  const previousPath = process.env.PROJECT_BACKFILL_REVIEW_PATH
  const previousUrl = process.env.MIGRATION_DATABASE_URL
  const directory = reviews ? await mkdtemp(join(tmpdir(), 'project-review-')) : null
  if (directory) {
    process.env.PROJECT_BACKFILL_REVIEW_PATH = join(directory, 'manifest.json')
    process.env.MIGRATION_DATABASE_URL = url
    await writeFile(
      process.env.PROJECT_BACKFILL_REVIEW_PATH,
      JSON.stringify({ version: 1, databaseId: projectBackfillDatabaseId(url), groupings: reviews })
    )
  }
  const runner = postgres(url, {
    max: 1,
    onnotice: () => undefined,
    max_lifetime: null,
    debug: onQuery ? (_connection, query) => onQuery(query) : false,
  })
  try {
    await runScriptMigrations(
      runner,
      scriptMigrations.filter((item) => item.name === '0032_project_membership')
    )
  } finally {
    await runner.end({ timeout: 2 })
    vi.stubEnv('PROJECT_BACKFILL_REVIEW_PATH', previousPath)
    vi.stubEnv('MIGRATION_DATABASE_URL', previousUrl)
    if (directory) await rm(directory, { recursive: true, force: true })
  }
}

/**
 * Seeds a root workspace, its fork, and a root workflow, then backfills and enforces the contract.
 */
export async function seed(sql: Sql) {
  await sql`INSERT INTO workspace (id, name, owner_id) VALUES ('root', 'Production', 'owner')`
  await sql`INSERT INTO workspace (id, name, owner_id, forked_from_workspace_id) VALUES ('child', 'Staging', 'owner', 'root')`
  await sql`INSERT INTO workflow VALUES ('flow', 'root', NULL)`
  await prepareAndEnforce(sql)
}

/** Whether the error is a PostgreSQL foreign key violation (`23503`). */
export const constraintFailure = (error: unknown) => getPostgresErrorCode(error) === '23503'
