import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from 'node:child_process'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import drizzleConfig from '@sim/db/drizzle.config'
import {
  completeProjectArchiveRepair,
  countPendingProjectArchiveRepairs,
  ensureProjectArchiveRepairJournal,
} from '@sim/db/maintenance/project-repairs'
import { prepareForcedPush } from '@sim/db/scripts/prepare-push'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { generateId } from '@sim/utils/id'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const databaseUrl = readTestDatabaseUrl()
const drizzleKitCli = fileURLToPath(new URL('bin.cjs', import.meta.resolve('drizzle-kit')))

/**
 * Runs a CLI with pipes. A spawn failure or timeout throws with the command, how long it ran, and
 * everything it printed: a hang otherwise leaves only `spawnSync ETIMEDOUT`, which cannot tell a
 * stalled launcher from a stalled query.
 */
function run(command: string, args: string[], options: SpawnSyncOptionsWithStringEncoding) {
  const started = performance.now()
  const result = spawnSync(command, args, options)
  if (result.error) {
    const elapsed = Math.round(performance.now() - started)
    throw new Error(
      `${command} ${args.join(' ')} failed after ${elapsed} ms: ${result.error.message}\n--- stdout\n${result.stdout}\n--- stderr\n${result.stderr}`,
      { cause: result.error }
    )
  }
  return result
}

describe('patched Drizzle push against PostgreSQL', () => {
  const databaseName = `push_policy_${generateId().replaceAll('-', '')}`
  let admin: Sql
  let sql: Sql
  let fixtureUrl: string
  let directory: string

  beforeAll(async () => {
    admin = postgres(databaseUrl, { max: 1, onnotice: () => {} })
    await admin`CREATE DATABASE ${admin(databaseName)}`
    const url = new URL(databaseUrl)
    url.pathname = `/${databaseName}`
    fixtureUrl = url.toString()
    sql = postgres(fixtureUrl, { max: 1, onnotice: () => {} })
    directory = await mkdtemp(join(tmpdir(), 'push-policy-'))
    await symlink(fileURLToPath(new URL('.', import.meta.url)), join(directory, 'scripts'))
    await writeFile(
      join(directory, 'drizzle.config.ts'),
      `export default {
  dialect: 'postgresql',
  schema: ${JSON.stringify(join(directory, 'schema.ts'))},
  schemaFilter: ['public', 'old_scope', 'new_scope'],
  tablesFilter: ${JSON.stringify(drizzleConfig.tablesFilter)},
  dbCredentials: { url: process.env.DATABASE_URL },
}`
    )
  })

  beforeEach(async () => {
    await sql`DROP SCHEMA IF EXISTS old_scope CASCADE`
    await sql`DROP SCHEMA IF EXISTS new_scope CASCADE`
    await sql`DROP SCHEMA public CASCADE`
    await sql`CREATE SCHEMA public`
  })

  afterAll(async () => {
    await sql?.end()
    if (admin) {
      await admin`DROP DATABASE IF EXISTS ${admin(databaseName)}`
      await admin.end()
    }
    if (directory) await rm(directory, { recursive: true, force: true })
  })

  async function schema(source: string) {
    await writeFile(
      join(directory, 'schema.ts'),
      `import { pgTable, pgSchema, pgEnum, text, integer, bigint, boolean, check, timestamp, unique, foreignKey } from ${JSON.stringify(import.meta.resolve('drizzle-orm/pg-core'))}
import { sql } from ${JSON.stringify(import.meta.resolve('drizzle-orm'))}
${source}`
    )
  }

  /**
   * Exercise the patched CLI with pipes, never a terminal or canned prompt answers. Launch it the
   * way `scripts/push.ts` does, with Bun: `bunx` follows the bin's `node` shebang instead, a
   * runtime and launcher production never uses.
   */
  function push(args = ['--force'], renameMode: string | undefined = 'create') {
    return run(
      'bun',
      [
        '--no-env-file',
        drizzleKitCli,
        'push',
        '--config',
        join(directory, 'drizzle.config.ts'),
        ...args,
      ],
      {
        env: { ...process.env, DATABASE_URL: fixtureUrl, SIM_DB_PUSH_RENAME_MODE: renameMode },
        encoding: 'utf8',
        timeout: 30_000,
      }
    )
  }

  function runPush(args: string[]) {
    return run(
      'bun',
      ['--no-env-file', fileURLToPath(new URL('./push.ts', import.meta.url)), ...args],
      {
        cwd: directory,
        env: { ...process.env, DATABASE_URL: fixtureUrl, MIGRATION_DATABASE_URL: fixtureUrl },
        encoding: 'utf8',
        timeout: 30_000,
      }
    )
  }

  async function legacyColumns() {
    await sql`CREATE TABLE records (id text PRIMARY KEY, old_label text, old_enabled boolean)`
    await sql`INSERT INTO records VALUES ('existing', 'original value', true)`
    await schema(`export const records = pgTable('records', {
  id: text('id').primaryKey(),
  newLabel: text('new_label').default('new default'),
  newEnabled: boolean('new_enabled').notNull().default(false),
})`)
  }

  it('requires approval to retire keyword writers and preserves updates when later reconciliation fails', async () => {
    await sql`CREATE TABLE knowledge_base (id text PRIMARY KEY, is_search_index boolean NOT NULL DEFAULT false)`
    await sql`CREATE TABLE embedding (id text PRIMARY KEY, content text NOT NULL)`
    await sql`CREATE TABLE embedding_keyword_search (id text PRIMARY KEY, content text NOT NULL)`
    await sql`INSERT INTO knowledge_base VALUES ('kb', false)`
    await sql`INSERT INTO embedding VALUES ('chunk', 'retained content')`
    await sql`INSERT INTO embedding_keyword_search VALUES ('chunk', 'obsolete content')`
    await sql.unsafe(`CREATE FUNCTION sync_embedding_keyword_search() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        DELETE FROM embedding_keyword_search WHERE id = NEW.id;
        RETURN NEW;
      END $$`)
    await sql`CREATE TRIGGER embedding_keyword_search_sync AFTER UPDATE ON embedding
      FOR EACH ROW EXECUTE FUNCTION sync_embedding_keyword_search()`
    await sql.unsafe(`CREATE FUNCTION sync_knowledge_base_keyword_search() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        DELETE FROM embedding_keyword_search;
        RETURN NEW;
      END $$`)
    await sql`CREATE TRIGGER knowledge_base_keyword_search_sync AFTER UPDATE ON knowledge_base
      FOR EACH ROW EXECUTE FUNCTION sync_knowledge_base_keyword_search()`
    await schema(`export const chunks = pgTable('embedding', {
      id: text('id').primaryKey(), content: text('content').notNull(),
    })
export const knowledgeBases = pgTable('knowledge_base', {
      id: text('id').primaryKey(), isSearchIndex: boolean('is_search_index').notNull().default(false),
    })`)
    const denied = runPush([])
    expect(denied.status, denied.stdout + denied.stderr).toBe(1)
    await sql`UPDATE embedding SET content = 'unapproved push retained writer' WHERE id = 'chunk'`
    expect(await sql`SELECT id FROM embedding_keyword_search`).toEqual([])
    const emptyDenied = runPush([])
    expect(emptyDenied.status, emptyDenied.stdout + emptyDenied.stderr).toBe(1)
    await sql`UPDATE knowledge_base SET is_search_index = false WHERE id = 'kb'`
    const result = runPush(['--force'])
    expect(result.status, result.stdout + result.stderr).not.toBe(0)
    expect(await sql`SELECT to_regclass('embedding_keyword_search') AS projection`).toEqual([
      { projection: null },
    ])
    await sql`UPDATE embedding SET content = 'updated content' WHERE id = 'chunk'`
    await sql`UPDATE knowledge_base SET is_search_index = true WHERE id = 'kb'`
    expect(await sql`SELECT content FROM embedding`).toEqual([{ content: 'updated content' }])
    expect(await sql`SELECT is_search_index FROM knowledge_base`).toEqual([
      { is_search_index: true },
    ])
  }, 30_000)

  it('keeps the provider-cleanup gate visible across session search paths', async () => {
    const scoped = postgres(fixtureUrl, {
      max: 1,
      connection: { search_path: 'old_scope,public' },
      onnotice: () => {},
    })
    try {
      await sql`CREATE SCHEMA old_scope`
      await ensureProjectArchiveRepairJournal(scoped)
      const repair = { workspaceId: 'archived', archivedAt: '2026-01-01', workflowIds: ['flow'] }
      await scoped`INSERT INTO project_backfill_archive_repairs (workspace_id,repair) VALUES ('archived',${JSON.stringify(repair)}::text::jsonb)`
      expect(await countPendingProjectArchiveRepairs(sql)).toBe(1)
      await completeProjectArchiveRepair(sql, repair)
      expect(await countPendingProjectArchiveRepairs(scoped)).toBe(0)
    } finally {
      await scoped.end()
    }
  })

  it.each([false, true])(
    'uses the direct migration connection for Project reconciliation (application URL present=%s)',
    async (applicationUrlPresent) => {
      const unavailable = new URL(fixtureUrl)
      unavailable.port = '1'
      const result = run(
        'bun',
        [
          '--no-env-file',
          fileURLToPath(new URL('./reconcile-project-membership.ts', import.meta.url)),
          '--prepare',
        ],
        {
          env: {
            ...process.env,
            DATABASE_URL: applicationUrlPresent ? unavailable.toString() : undefined,
            MIGRATION_DATABASE_URL: fixtureUrl,
          },
          encoding: 'utf8',
          timeout: 15_000,
        }
      )
      expect(result.status, result.stdout + result.stderr).toBe(0)
    },
    30_000
  )

  it.each([false, true])(
    'refuses Project contract through push and preserves legacy assignments (copied=%s)',
    async (copied) => {
      await sql`CREATE TABLE project (id text PRIMARY KEY)`
      await sql`CREATE TABLE workspace (id text PRIMARY KEY)`
      await sql`CREATE TABLE project_workspace (project_id text NOT NULL, workspace_id text NOT NULL UNIQUE)`
      await sql`INSERT INTO project VALUES ('retained')`
      await sql`INSERT INTO workspace VALUES ('environment')`
      await sql`INSERT INTO project_workspace VALUES ('retained', 'environment')`
      if (copied) {
        await sql`ALTER TABLE workspace ADD COLUMN project_id text`
        await sql`UPDATE workspace SET project_id = 'retained'`
      }
      await schema(`export const projects = pgTable('project', { id: text('id').primaryKey() })
export const workspaces = pgTable('workspace', { id: text('id').primaryKey(), projectId: text('project_id').notNull() })`)
      const result = runPush(['--force'])
      expect(result.status, result.stdout + result.stderr).toBe(1)
      expect(await sql`SELECT * FROM project_workspace`).toEqual([
        { project_id: 'retained', workspace_id: 'environment' },
      ])
      expect(await sql`SELECT id FROM workspace`).toEqual([{ id: 'environment' }])
      expect(
        await sql`SELECT attnotnull FROM pg_attribute WHERE attrelid = 'workspace'::regclass AND attname = 'project_id' AND NOT attisdropped`
      ).toEqual(copied ? [{ attnotnull: false }] : [])
    },
    30_000
  )

  it('installs native Project constraints through the fresh-push reconciler and preserves it on replay', async () => {
    function reconcileProjects() {
      const result = run(
        'bun',
        [
          '--no-env-file',
          fileURLToPath(new URL('./reconcile-project-membership.ts', import.meta.url)),
        ],
        {
          env: { ...process.env, DATABASE_URL: fixtureUrl, MIGRATION_DATABASE_URL: fixtureUrl },
          encoding: 'utf8',
          timeout: 15000,
        }
      )
      expect(result.status, result.stdout + result.stderr).toBe(0)
    }
    await schema(`export const projects = pgTable('project', {
  id: text('id').primaryKey(), name: text('name').notNull(), ownerId: text('owner_id').notNull(),
  organizationScopeKey: text('organization_scope_key').generatedAlwaysAs(sql\`CASE WHEN organization_id IS NULL THEN 'personal' ELSE 'organization:' || organization_id END\`),
  organizationId: text('organization_id'), archivedAt: timestamp('archived_at'), updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, (t) => [unique('project_id_organization_scope_unique').on(t.id, t.organizationScopeKey)])
export const workspaces = pgTable('workspace', {
  id: text('id').primaryKey(), name: text('name').notNull(), ownerId: text('owner_id').notNull(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'restrict' }),
  organizationScopeKey: text('organization_scope_key').generatedAlwaysAs(sql\`CASE WHEN organization_id IS NULL THEN 'personal' ELSE 'organization:' || organization_id END\`),
  organizationId: text('organization_id'), archivedAt: timestamp('archived_at'), forkedFromWorkspaceId: text('forked_from_workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
}, (t) => [
  unique('workspace_id_project_unique').on(t.id, t.projectId),
  foreignKey({name: 'workspace_project_organization_fk', columns: [t.projectId,t.organizationScopeKey], foreignColumns: [projects.id,projects.organizationScopeKey]}),
  foreignKey({name: 'workspace_fork_project_fk', columns: [t.forkedFromWorkspaceId,t.projectId], foreignColumns: [t.id,t.projectId]}),
])
export const workflows = pgTable('workflow', {
  id: text('id').primaryKey(), workspaceId: text('workspace_id'), archivedAt: timestamp('archived_at'),
})`)
    const first = push()
    expect(first.status, first.stdout + first.stderr).toBe(0)
    reconcileProjects()
    expect(await sql`SELECT to_regclass('public.project_membership_rollout') AS marker`).toEqual([
      { marker: null },
    ])
    await sql`INSERT INTO project (id,name,owner_id) VALUES ('empty','Empty','owner')`
    await sql`DELETE FROM project WHERE id = 'empty'`
    await sql.begin(async (tx) => {
      await tx`INSERT INTO project (id,name,owner_id) VALUES ('family','Family','owner')`
      await tx`INSERT INTO workspace (id,name,owner_id,project_id,forked_from_workspace_id) VALUES ('root','Root','owner','family',NULL), ('fork','Fork','owner','family','root')`
    })
    const repeated = push()
    expect(repeated.status, repeated.stdout + repeated.stderr).toBe(0)
    reconcileProjects()
    expect(await sql`SELECT to_regclass('public.project_membership_rollout') AS marker`).toEqual([
      { marker: null },
    ])
    expect(await sql`SELECT id,project_id FROM workspace ORDER BY id`).toEqual([
      { id: 'fork', project_id: 'family' },
      { id: 'root', project_id: 'family' },
    ])
    await expect(
      sql`UPDATE workspace SET organization_id = 'other' WHERE id = 'fork'`
    ).rejects.toMatchObject({ code: '23503' })
    await sql`DELETE FROM workspace`
    expect(await sql`SELECT to_regclass('public.project_workspace') AS legacy`).toEqual([
      { legacy: null },
    ])
  }, 60_000)

  it('preserves populated composite folder references when schema push is repeated', async () => {
    await schema(`export const folders = pgTable('folder', {
  id: text('id').primaryKey(), resourceType: text('resource_type').notNull(),
  workspaceId: text('workspace_id').notNull(), parentId: text('parent_id'),
}, (t) => [
  unique('folder_workspace_owner_type_unique').on(t.id, t.workspaceId, t.resourceType),
  foreignKey({ name: 'folder_workspace_parent_owner_fk', columns: [t.parentId, t.workspaceId, t.resourceType], foreignColumns: [t.id, t.workspaceId, t.resourceType] }),
])`)
    const first = push()
    expect(first.status, first.stdout + first.stderr).toBe(0)
    await sql`INSERT INTO folder (id, workspace_id, resource_type, parent_id)
      VALUES ('parent', 'workspace-a', 'file', NULL), ('child', 'workspace-a', 'file', 'parent')`
    const repeated = push()
    expect(repeated.status, repeated.stdout + repeated.stderr).toBe(0)
    expect(await sql`SELECT id, parent_id, workspace_id FROM folder ORDER BY id`).toEqual([
      { id: 'child', parent_id: 'parent', workspace_id: 'workspace-a' },
      { id: 'parent', parent_id: null, workspace_id: 'workspace-a' },
    ])
    await expect(
      sql`UPDATE folder SET workspace_id = 'workspace-b' WHERE id = 'child'`
    ).rejects.toMatchObject({ code: '23503' })
  }, 60_000)

  it('adds a composite unique constraint before the foreign keys that reference it', async () => {
    await sql`CREATE TABLE folder (id text PRIMARY KEY, resource_type text NOT NULL, parent_id text)`
    await sql`INSERT INTO folder VALUES ('parent', 'file', NULL), ('child', 'file', 'parent')`
    await schema(`export const folders = pgTable('folder', {
  id: text('id').primaryKey(), resourceType: text('resource_type').notNull(),
  projectId: text('project_id'), parentId: text('parent_id'),
}, (t) => [
  unique('folder_project_owner_type_unique').on(t.id, t.projectId, t.resourceType),
  foreignKey({ name: 'folder_project_parent_owner_fk', columns: [t.parentId, t.projectId, t.resourceType], foreignColumns: [t.id, t.projectId, t.resourceType] }),
])`)
    const result = push()
    expect(result.status, result.stdout + result.stderr).toBe(0)
    await sql`UPDATE folder SET project_id = 'project' WHERE id = 'parent'`
    await expect(
      sql`UPDATE folder SET project_id = 'other' WHERE id = 'child'`
    ).rejects.toMatchObject({ code: '23503' })
  }, 30_000)

  it('retires the legacy size bridge without losing bigint or unbackfilled values', async () => {
    await sql`CREATE TABLE workspace_files (id text PRIMARY KEY, size integer NOT NULL, size_bytes bigint)`
    await sql`INSERT INTO workspace_files VALUES ('legacy', 123, NULL), ('large', 2147483647, 5000000000)`
    await sql.unsafe(
      await readFile(
        new URL('../migrations/0308_workspace_file_size_cutover.sql', import.meta.url),
        'utf8'
      )
    )
    await prepareForcedPush(sql)
    await prepareForcedPush(sql)
    await schema(`export const files = pgTable('workspace_files', {
      id: text('id').primaryKey(), sizeBytes: bigint('size_bytes', { mode: 'number' }),
    })`)
    const result = push()
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(await sql`SELECT id, size_bytes::text FROM workspace_files ORDER BY id`).toEqual([
      { id: 'large', size_bytes: '5000000000' },
      { id: 'legacy', size_bytes: '123' },
    ])
    expect(
      await sql`SELECT to_regprocedure('sync_workspace_file_size_columns()') AS bridge`
    ).toEqual([{ bridge: null }])
  }, 30_000)

  it('rolls back preparation instead of cascading unknown dependencies', async () => {
    await sql`CREATE TABLE workspace_files (id text PRIMARY KEY, size integer NOT NULL, size_bytes bigint)`
    await sql`INSERT INTO workspace_files VALUES ('legacy', 123, NULL)`
    await sql.unsafe(
      await readFile(
        new URL('../migrations/0308_workspace_file_size_cutover.sql', import.meta.url),
        'utf8'
      )
    )
    await sql`CREATE VIEW retained_sizes AS SELECT size FROM workspace_files`
    await expect(prepareForcedPush(sql)).rejects.toThrow('depend')
    expect(await sql`SELECT size, size_bytes FROM workspace_files`).toEqual([
      { size: 123, size_bytes: null },
    ])
    expect(
      await sql`SELECT tgname FROM pg_trigger WHERE tgrelid = 'workspace_files'::regclass AND NOT tgisinternal`
    ).toEqual([{ tgname: 'workspace_files_sync_size_columns' }])
  })

  it('prepares both fresh databases and legacy schemas without the new column', async () => {
    await prepareForcedPush(sql)
    await sql`CREATE TABLE workspace_files (id text PRIMARY KEY, size integer NOT NULL)`
    await sql`INSERT INTO workspace_files VALUES ('legacy', 456)`
    await prepareForcedPush(sql)
    expect(await sql`SELECT * FROM workspace_files`).toEqual([{ id: 'legacy', size_bytes: '456' }])
  })

  it('initializes a fresh database', async () => {
    await schema(`export const records = pgTable('records', {
  id: text('id').primaryKey(), enabled: boolean('enabled').notNull().default(false),
})`)
    const result = push()
    expect(result.status, result.stdout + result.stderr).toBe(0)
    await sql`INSERT INTO records (id) VALUES ('new-row')`
    expect(await sql`SELECT * FROM records`).toEqual([{ id: 'new-row', enabled: false }])
  }, 30_000)

  it('creates independent columns across ambiguous pairs and can be rerun', async () => {
    await legacyColumns()
    const result = push()
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(result.stdout + result.stderr).not.toContain(
      'Interactive prompts require a TTY terminal'
    )
    expect(await sql`SELECT * FROM records`).toEqual([
      { id: 'existing', new_label: 'new default', new_enabled: false },
    ])
    const repeated = push()
    expect(repeated.status, repeated.stdout + repeated.stderr).toBe(0)
    expect(repeated.stdout).toContain('No changes detected')
  }, 60_000)

  it('creates independent tables and enums while preserving runner journals', async () => {
    await sql`CREATE TYPE old_status AS ENUM ('active')`
    await sql`CREATE TABLE old_records (id text PRIMARY KEY, status old_status)`
    await sql`INSERT INTO old_records VALUES ('old-row', 'active')`
    await sql`CREATE TABLE script_migrations (name text PRIMARY KEY)`
    await sql`INSERT INTO script_migrations VALUES ('completed-fixture-migration')`
    await ensureProjectArchiveRepairJournal(sql)
    await sql`INSERT INTO project_backfill_archive_repairs (workspace_id, repair)
      VALUES ('pending-workspace', '{"workspaceId":"pending-workspace"}'::jsonb)`
    await schema(`export const status = pgEnum('new_status', ['active'])
export const records = pgTable('new_records', { id: text('id').primaryKey(), status: status('status') })`)
    const result = push()
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(await sql`SELECT * FROM new_records`).toEqual([])
    expect(
      await sql`SELECT to_regclass('old_records') AS old_table, to_regtype('old_status') AS old_type`
    ).toEqual([{ old_table: null, old_type: null }])
    expect(await sql`SELECT * FROM script_migrations`).toEqual([
      { name: 'completed-fixture-migration' },
    ])
    expect(await sql`SELECT * FROM project_backfill_archive_repairs`).toEqual([
      {
        workspace_id: 'pending-workspace',
        repair: { workspaceId: 'pending-workspace' },
        completed_at: null,
      },
    ])
  }, 30_000)

  it('creates a new schema instead of moving a removed schema', async () => {
    await sql`CREATE SCHEMA old_scope`
    await sql`CREATE TABLE old_scope.records (id text PRIMARY KEY)`
    await sql`INSERT INTO old_scope.records VALUES ('old-row')`
    await schema(`export const scope = pgSchema('new_scope')
export const records = scope.table('records', { id: text('id').primaryKey() })`)
    const result = push()
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(await sql`SELECT * FROM new_scope.records`).toEqual([])
    expect(await sql`SELECT to_regnamespace('old_scope') AS old_schema`).toEqual([
      { old_schema: null },
    ])
  }, 30_000)

  it('keeps the data-loss approval independent of rename resolution', async () => {
    await legacyColumns()
    const result = push([])
    expect(result.status, result.stdout + result.stderr).toBe(1)
    expect(result.stdout).toContain('Found data-loss statements')
    expect(await sql`SELECT * FROM records`).toEqual([
      { id: 'existing', old_label: 'original value', old_enabled: true },
    ])
  }, 30_000)

  it('retains native rename prompts when the policy is not enabled', async () => {
    await legacyColumns()
    const result = push(['--force'], 'prompt')
    expect(result.status, result.stdout + result.stderr).toBe(1)
    expect(result.stdout + result.stderr).toContain('Interactive prompts require a TTY terminal')
    expect(await sql`SELECT old_label FROM records`).toEqual([{ old_label: 'original value' }])
  }, 30_000)

  it('propagates a database DDL error instead of reporting success', async () => {
    await sql`CREATE TABLE records (id text PRIMARY KEY, value integer)`
    await sql`INSERT INTO records VALUES ('invalid-row', -1)`
    await schema(`export const records = pgTable('records', {
  id: text('id').primaryKey(), value: integer('value'),
}, (table) => [check('nonnegative_value', sql\`\${table.value} >= 0\`)])`)
    const result = push()
    expect(result.status, result.stdout + result.stderr).toBe(1)
    expect(result.stderr).toContain('23514')
    expect(await sql`SELECT value FROM records`).toEqual([{ value: -1 }])
  }, 30_000)
})
