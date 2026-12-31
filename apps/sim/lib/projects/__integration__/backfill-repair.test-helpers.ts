/**
 * The operator archive repair fixture the backfill-repair suites share: a throwaway database
 * migrated to the full compatible schema, a Redis cache and subscriber, a local realtime server,
 * and a runner for the backfill operator script.
 */
import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { switchProjectMembershipAuthority } from '@sim/db/maintenance/project-rollout'
import journal from '@sim/db/migrations/meta/_journal.json'
import { readTestDatabaseUrl, readTestRedisUrl } from '@sim/db/testing/test-infrastructure'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { generateId } from '@sim/utils/id'
import Redis from 'ioredis'
import postgres from 'postgres'
import { afterAll, beforeAll } from 'vitest'

const admin = postgres(readTestDatabaseUrl(), { max: 1 })
const name = `project_repair_test_${generateId().replaceAll('-', '')}`
/** URL of the throwaway database the fixture creates and drops. */
export const url = new URL(readTestDatabaseUrl())
url.pathname = `/${name}`
/** Single connection to the throwaway database. */
export const client = postgres(url.toString(), { max: 1, onnotice: () => {} })
/** Temporary directory holding the manifest, report, and migration copy; set in `beforeAll`. */
export let directory: string
let manifest: string
/** Path of the operator report the default `run` writes; set in `beforeAll`. */
export let report: string
const redisUrl = readTestRedisUrl()
/** Redis client for reading and seeding the MCP tool cache; set in `beforeAll`. */
export let cache: Redis
let subscriber: Redis
/** MCP server whose workspace tool cache entry is `cacheKey`. */
export const mcpServerId = generateId()
/** Redis key of the MCP server's cached workspace tools; teardown deletes it. */
export const cacheKey = `mcp:tools:workspace:env:server:${mcpServerId}`
/** Every message published on `mcp:workflow_tools_changed`, parsed, in arrival order. */
export const published: unknown[] = []
/**
 * Settles once `published` holds everything Redis accepted before this call: the subscriber
 * connection carries its messages and this reply in the order Redis wrote them.
 */
export async function receivePublished(): Promise<void> {
  await subscriber.ping()
}
/**
 * Holds the realtime server's reply to `slow-` workflow notifications until resolved; teardown
 * resolves it.
 */
export const releaseNotifications = createDeferred<void>()
/** Whether the realtime server was notified for the workflow named `tail`. */
export let tailNotified = false
const realtime = createServer(async (request, response) => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  const { workflowId } = JSON.parse(Buffer.concat(chunks).toString()) as { workflowId: string }
  if (workflowId === 'tail') tailNotified = true
  if (workflowId.startsWith('slow-')) await releaseNotifications.promise
  response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
})
/**
 * Environment the operator script runs with: the throwaway database, test Redis, and local realtime
 * server.
 */
export const environment = {
  ...process.env,
  DATABASE_URL: url.toString(),
  MIGRATION_DATABASE_URL: url.toString(),
  REDIS_URL: redisUrl,
  SOCKET_SERVER_URL: process.env.SOCKET_SERVER_URL,
}
/** Promisified `execFile`. */
export const execute = promisify(execFile)
/**
 * Runs the backfill operator script's `command` against the fixture; every command but `plan` also
 * writes the report and acknowledges a drained release.
 */
export const run = (command: string, artifacts = { manifest, report }) =>
  execute(
    'bun',
    [
      '--no-env-file',
      'scripts/backfill-projects.ts',
      command,
      '--manifest',
      artifacts.manifest,
      ...(command === 'plan' ? [] : ['--report', artifacts.report, '--ack-release-drained']),
    ],
    {
      cwd: new URL('../../../', import.meta.url),
      env: environment,
      timeout: 45000,
    }
  )

/** Creates the fixture database, Redis clients and realtime server for the enclosing suite. */
export function useRepairFixture() {
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'project-repair-test-'))
    manifest = join(directory, 'manifest.json')
    report = join(directory, 'report.json')
    cache = new Redis(redisUrl)
    subscriber = new Redis(redisUrl)
    subscriber.on('message', (_channel, message) => published.push(JSON.parse(message)))
    await new Promise<void>((resolve) => realtime.listen(0, '127.0.0.1', resolve))
    const address = realtime.address()
    if (!address || typeof address === 'string') throw new Error('Realtime fixture failed to bind')
    environment.SOCKET_SERVER_URL = `http://127.0.0.1:${address.port}`
    await subscriber.subscribe('mcp:workflow_tools_changed')
    await admin.unsafe(`CREATE DATABASE "${name}"`)
    await client.unsafe(
      'CREATE EXTENSION vector; CREATE EXTENSION btree_gin; CREATE EXTENSION pg_trgm'
    )
    const folder = join(directory, 'migrations')
    await mkdir(join(folder, 'meta'), { recursive: true })
    const expansion = journal.entries.find((entry) => entry.tag === '0406_workspace_project_column')
    if (!expansion) throw new Error('Missing expansion migration')
    const entries = journal.entries.filter((entry) => entry.when <= expansion.when)
    const source = new URL('../../../../../packages/db/migrations/', import.meta.url)
    for (const entry of entries)
      await copyFile(new URL(`${entry.tag}.sql`, source), join(folder, `${entry.tag}.sql`))
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }))
    await execute(
      'bun',
      [
        '--no-env-file',
        '-e',
        `
      import postgres from 'postgres';
      import { drizzle } from 'drizzle-orm/postgres-js';
      import { migrate } from 'drizzle-orm/postgres-js/migrator';
      import { runScriptMigrations, scriptMigrations } from '@sim/db/script-migrations/index';
      const sql = postgres(process.env.MIGRATION_DATABASE_URL,{max:1,onnotice:()=>{}});
      const membershipIndex = scriptMigrations.findIndex((item) => item.name === '0032_project_membership');
      if (membershipIndex < 0) throw new Error('Missing membership script migration');
      try { await migrate(drizzle(sql),{migrationsFolder:process.env.FIXTURE_MIGRATIONS}); await runScriptMigrations(sql, scriptMigrations.slice(0, membershipIndex)); }
      finally { await sql.end(); }
    `,
      ],
      {
        cwd: new URL('../../../../../packages/db/', import.meta.url),
        env: { ...environment, FIXTURE_MIGRATIONS: folder },
        timeout: 120000,
      }
    )
    /** Added after the expansion, and read by the workflow cleanup the operator runs. */
    await client`ALTER TABLE workflow ADD COLUMN owner_is_stand_in boolean DEFAULT false NOT NULL`
    await client`SELECT pg_advisory_lock(hashtextextended('sim:project-backfill-operator', 0))`
    try {
      await switchProjectMembershipAuthority(client)
    } finally {
      await client`SELECT pg_advisory_unlock(hashtextextended('sim:project-backfill-operator', 0))`
    }
  }, 120000)

  afterAll(async () => {
    releaseNotifications.resolve()
    await new Promise<void>((resolve, reject) => {
      realtime.close((error) => (error ? reject(error) : resolve()))
      realtime.closeAllConnections()
    })
    await cache.del(cacheKey)
    await Promise.all([cache.quit(), subscriber.quit()])
    await client.end({ timeout: 2 })
    await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
    await admin.end()
    await rm(directory, { recursive: true, force: true })
  })
}
