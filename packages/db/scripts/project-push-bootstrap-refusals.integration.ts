import { readFile } from 'node:fs/promises'
import journal from '@sim/db/migrations/meta/_journal.json'
import { applyMigration } from '@sim/db/scripts/migration-fixture'
import {
  preProjectDatabase,
  projectSchema,
  REFUSAL,
  registerPreProjectTemplate,
  runPush,
} from '@sim/db/scripts/project-push-bootstrap.test-helpers'
import type { Sql } from 'postgres'
import { describe, expect, it } from 'vitest'

async function migrationSql(tag: string): Promise<string> {
  return readFile(new URL(`../migrations/${tag}.sql`, import.meta.url), 'utf8')
}

/** Replays a versioned migration on one session, as the migrator does. */
async function replayMigration(sql: Sql, tag: string): Promise<void> {
  const session = await sql.reserve()
  try {
    await applyMigration(session, await migrationSql(tag))
  } finally {
    session.release()
  }
}

/** Everything a refused push must leave exactly as it found it. */
async function retainedState(sql: Sql) {
  const schema = await projectSchema(sql)
  return {
    schema,
    workspaces: await sql`SELECT to_jsonb(w) AS row FROM workspace w ORDER BY id`,
    folders: await sql`SELECT to_jsonb(f) AS row FROM folder f ORDER BY id`,
    projects: schema.project ? await sql`SELECT to_jsonb(p) AS row FROM project p ORDER BY id` : [],
    connector: schema.connector
      ? await sql`SELECT * FROM project_workspace ORDER BY workspace_id`
      : [],
  }
}

describe('development schema push of a database that predates Projects', () => {
  registerPreProjectTemplate()

  it.each([
    {
      state: 'a connector with live memberships',
      async build(sql: Sql) {
        await sql.unsafe(await migrationSql('0394_project_foundation'))
        await sql`INSERT INTO project (id, name, owner_id) VALUES ('legacy', 'Legacy', 'owner')`
        await sql`INSERT INTO project_workspace (project_id, workspace_id) VALUES ('legacy', 'personal')`
      },
    },
    {
      state: 'an empty connector without the column expansion',
      async build(sql: Sql) {
        await sql.unsafe(await migrationSql('0394_project_foundation'))
      },
    },
    {
      state: 'Projects without a connector or required column',
      async build(sql: Sql) {
        await sql.unsafe(await migrationSql('0394_project_foundation'))
        await sql`DROP TABLE project_workspace`
      },
    },
    {
      state: 'a workspace Project column without Projects',
      async build(sql: Sql) {
        await sql`ALTER TABLE workspace ADD COLUMN project_id text`
      },
    },
    {
      state: 'folder Project ownership without Projects',
      async build(sql: Sql) {
        await sql`ALTER TABLE folder ADD COLUMN project_id text`
        await sql`UPDATE folder SET project_id = 'orphaned'`
      },
    },
    {
      state: 'a versioned expansion awaiting its script migration',
      async build(sql: Sql) {
        await sql.unsafe(await migrationSql('0394_project_foundation'))
        await replayMigration(sql, '0406_workspace_project_column')
        const expansion = journal.entries.find(
          (entry) => entry.tag === '0406_workspace_project_column'
        )
        await sql`CREATE SCHEMA drizzle`
        await sql`CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint)`
        await sql`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('fixture', ${expansion?.when ?? 0})`
      },
    },
    {
      state: 'an expansion whose connector holds memberships',
      async build(sql: Sql) {
        await sql.unsafe(await migrationSql('0394_project_foundation'))
        await replayMigration(sql, '0406_workspace_project_column')
        await sql`INSERT INTO project (id, name, owner_id) VALUES ('legacy', 'Legacy', 'owner')`
        await sql`INSERT INTO project_workspace (project_id, workspace_id) VALUES ('legacy', 'personal')`
      },
    },
  ])(
    'refuses development push of $state',
    async ({ build }) => {
      await preProjectDatabase(async (sql, url) => {
        await build(sql)
        const before = await retainedState(sql)
        const refused = runPush(url, true)
        expect(refused.status, refused.output).toBe(1)
        expect(refused.output).toContain(REFUSAL)
        expect(await retainedState(sql)).toEqual(before)
        expect(
          await sql`SELECT name FROM script_migrations WHERE name = '0032_project_membership'`
        ).toEqual([])
      })
    },
    120_000
  )
})
