/** The schema, connection and seeding the workspace file search dispatcher suites share. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { withUtcTimestamps } from '@sim/db/timestamps'
import { generateId } from '@sim/utils/id'
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, type Mock } from 'vitest'

/** One node of a PostgreSQL `EXPLAIN (FORMAT JSON, BUFFERS)` plan. */
export interface QueryPlan {
  'Node Type': string
  'Relation Name'?: string
  'Index Name'?: string
  'Index Cond'?: string
  'Shared Hit Blocks': number
  'Shared Read Blocks': number
  Plans?: QueryPlan[]
}

/** Every node of the plan tree, the root first, depth-first. */
export function planNodes(plan: QueryPlan): QueryPlan[] {
  return [plan, ...(plan.Plans ?? []).flatMap(planNodes)]
}

/** Private schema the suites create, search first, and drop on teardown. */
export const schemaName = `dispatch_test_${generateId().replaceAll('-', '')}`
const databaseUrl = readTestDatabaseUrl()
/** Every statement the dispatcher issues, so a test can EXPLAIN the exact SQL it ran. */
export const statements: { query: string; params: readonly unknown[] }[] = []
/**
 * Connection that searches the private schema before `public` and logs each statement into
 * `statements`.
 */
export const connection = postgres(
  databaseUrl,
  withUtcTimestamps({
    max: 3,
    prepare: false,
    fetch_types: false,
    connection: { search_path: `${schemaName},public` },
    onnotice: () => {},
    debug: (_connection: unknown, query: string, params: readonly unknown[]) => {
      statements.push({ query, params })
    },
  })
)
const readMigration = (file: string) =>
  readFileSync(resolve(process.cwd(), '../../packages/db/migrations', file), 'utf8')
/** 0468 redefines the file trigger without the retired workspace-queue enqueue. */
const currentMarkPending = readMigration('0468_retire_legacy_search_and_contracts.sql')
  .split('--> statement-breakpoint')
  .find((statement) =>
    statement.includes('CREATE OR REPLACE FUNCTION workspace_file_search_mark_pending()')
  )
if (!currentMarkPending)
  throw new Error('0468 no longer defines workspace_file_search_mark_pending')
const migration = [
  readMigration('0426_file_search_owner_scope.sql'),
  readMigration('0428_file_search_dependency_owner.sql'),
  currentMarkPending,
  readMigration('0529_file_search_owner_cover_index.sql'),
]
  .join('\n--> statement-breakpoint\n')
  .replaceAll('"public".', `"${schemaName}".`)

/**
 * Applies the owner-scope search migrations (0426, 0428, 0468's current trigger, and 0529's walk
 * index) to the private schema in order, the way the migrator replays them: everything after an
 * embedded COMMIT autocommits.
 */
export async function migrateOwnerSearch() {
  const session = await connection.reserve()
  try {
    await session`BEGIN`
    for (const statement of migration.split('--> statement-breakpoint'))
      if (statement.trim()) await session.unsafe(statement)
    await session`COMMIT`
  } finally {
    await session`ROLLBACK`
    await session`RESET lock_timeout`
    session.release()
  }
}

/** Creates the isolated dispatcher schema for the enclosing suite and resets it before each test. */
export function useDispatchSchema(
  database: { current: PostgresJsDatabase | undefined },
  mocks: { batchTrigger: Mock }
) {
  beforeAll(async () => {
    await connection`CREATE SCHEMA ${connection(schemaName)}`
    await connection`CREATE TABLE workspace_file_search_backfill (
      id text PRIMARY KEY, after_workspace_id text, after_file_id text,
      completed_at timestamp, updated_at timestamp NOT NULL
    )`
    /**
     * `workspace_id` is nullable here because it is nullable in production. Declaring it NOT NULL
     * lets PostgreSQL discard the walk's `workspace_id IS NOT NULL` clause as trivially true, after
     * which it can no longer prove the partial keyset index covers the query and silently stops
     * using it.
     */
    await connection`CREATE TABLE workspace_files (
      id text PRIMARY KEY, workspace_id text, context text NOT NULL,
      deleted_at timestamp, content_updated_at timestamp NOT NULL,
      project_id text, organization_id text, chat_id text, key text NOT NULL DEFAULT 'key'
    )`
    await connection`CREATE TABLE workflow_test (body_file_id text, workspace_id text, deleted_at timestamp)`
    await connection`CREATE TABLE changelog_release (body_file_id text, workspace_id text)`
    await connection`CREATE TABLE workspace_file_search_revision (
      file_id text PRIMARY KEY, workspace_id text NOT NULL,
      source_content_updated_at timestamp NOT NULL, status text NOT NULL DEFAULT 'pending',
      build_id text, failure_reason text, line_count integer NOT NULL DEFAULT 0,
      indexed_bytes integer NOT NULL DEFAULT 0, chunk_count integer NOT NULL DEFAULT 0,
      dispatched_at timestamp, handoff_expires_at timestamp,
      build_started_at timestamp, abandoned_builds integer NOT NULL DEFAULT 0,
      last_build_artifact_key text,
      updated_at timestamp NOT NULL DEFAULT now()
    )`
    await connection`CREATE INDEX workspace_files_workspace_active_keyset_idx
      ON workspace_files (workspace_id, id)
      WHERE deleted_at IS NULL AND context = 'workspace' AND workspace_id IS NOT NULL`
    await connection`CREATE INDEX workspace_file_search_revision_pending_idx
      ON workspace_file_search_revision
      (workspace_id, updated_at, file_id, source_content_updated_at)
      WHERE status = 'pending' AND dispatched_at IS NULL`
    await connection`CREATE INDEX workspace_file_search_revision_build_idx
      ON workspace_file_search_revision (build_id)`
    await connection`CREATE INDEX workspace_file_search_revision_active_idx
      ON workspace_file_search_revision (dispatched_at, workspace_id)
      WHERE status = 'pending' AND dispatched_at IS NOT NULL`
    await connection`INSERT INTO workspace_file_search_backfill (id, updated_at)
      VALUES ('file-search-owners-v3', '2026-09-16 00:00:00')`
    await connection`CREATE TABLE workspace_file_search_build (id text PRIMARY KEY, workspace_id text NOT NULL, file_id text NOT NULL, expires_at timestamp)`
    await connection`CREATE TABLE workspace_file_search_chunk (build_id text NOT NULL, workspace_id text NOT NULL, content text NOT NULL, ordinal integer NOT NULL, PRIMARY KEY(build_id, ordinal))`
    await connection`CREATE INDEX workspace_file_search_build_cleanup_idx
      ON workspace_file_search_build (expires_at, id) WHERE expires_at IS NOT NULL`
    await migrateOwnerSearch()
    database.current = drizzle(connection)
  })

  beforeEach(async () => {
    mocks.batchTrigger.mockReset()
    await connection`DROP TRIGGER IF EXISTS slow_backfill ON workspace_file_search_backfill`
    await connection`TRUNCATE workspace_files, workspace_file_search_revision, file_search_dispatch_queue, workspace_file_search_build, workspace_file_search_chunk CASCADE`
    await connection`INSERT INTO workspace_file_search_backfill (id, updated_at)
      VALUES ('file-search-owners-v3', '2026-09-16 00:00:00')
      ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at, completed_at = NULL,
        after_workspace_id = NULL, after_entity_type = NULL, after_entity_id = NULL, after_file_id = NULL`
  })

  afterAll(async () => {
    try {
      await connection`DROP SCHEMA ${connection(schemaName)} CASCADE`
    } finally {
      await connection.end()
      database.current = undefined
    }
  })
}

/**
 * Marks the backfill complete and enqueues the owner with `queued` pending revisions plus `active`
 * already dispatched ones, as workspace or project files.
 */
export async function seedQueue(
  workspaceId: string,
  queued: number,
  active = 0,
  entityType: 'workspace' | 'project' = 'workspace'
) {
  await connection`UPDATE workspace_file_search_backfill SET completed_at = now()`
  await connection`INSERT INTO workspace_files (id, workspace_id, context, project_id, content_updated_at)
      SELECT ${entityType === 'workspace' ? '' : 'project-'} || ${workspaceId} || '-' || lpad(n::text, 6, '0'),
        ${entityType === 'workspace' ? workspaceId : null}, ${entityType}, ${entityType === 'project' ? workspaceId : null}, '2026-09-16'
      FROM generate_series(1, ${queued + active}) n`
  await connection`INSERT INTO workspace_file_search_revision
      (file_id, workspace_id, entity_type, entity_id, source_content_updated_at, status, updated_at, dispatched_at)
      SELECT id, workspace_id, context, coalesce(project_id, workspace_id), content_updated_at, 'pending', '2026-09-16',
        CASE WHEN row_number() OVER (ORDER BY id DESC) <= ${active} THEN now() ELSE NULL END
      FROM workspace_files WHERE context = ${entityType} AND coalesce(project_id, workspace_id) = ${workspaceId}`
  await connection`INSERT INTO file_search_dispatch_queue
      (entity_type, entity_id, enqueued_at, updated_at) VALUES (${entityType}, ${workspaceId}, now(), now())`
}
