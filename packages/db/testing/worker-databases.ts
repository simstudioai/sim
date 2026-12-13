import postgres from 'postgres'
import type { TestProject } from 'vitest/node'
import { readTestDatabaseUrl, workerTestDatabaseUrl } from './test-infrastructure'

/**
 * Vitest `globalSetup` for every `--mode integration` run (`integrationTestConfig` in
 * `vitest.shared.ts`). Before any worker starts, it clones the provisioned `TEST_DATABASE_URL`
 * database once per worker (`CREATE DATABASE <base>_w<N> TEMPLATE <base>`), and drops the clones
 * when the run ends. Cloning copies the schema each provisioning path built, triggers and
 * constraints included, so a worker's database is exactly what a serial run would have used.
 *
 * PostgreSQL refuses to copy a database anything is connected to, so the base must have no open
 * connections here; nothing connects to it afterwards, because every worker's setup file points
 * `TEST_DATABASE_URL` at its clone (`isolateIntegrationWorker`). `INTEGRATION_KEEP_WORKER_DATABASES=true`
 * leaves the clones in place for follow-up measurements (`scripts/test-integration.ts` sets it for a
 * retained benchmark run).
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const baseUrl = new URL(readTestDatabaseUrl())
  const template = decodeURIComponent(baseUrl.pathname.slice(1))
  const clones = Array.from({ length: project.config.maxWorkers }, (_, index) =>
    decodeURIComponent(
      new URL(workerTestDatabaseUrl(baseUrl.toString(), index + 1)).pathname.slice(1)
    )
  )
  const maintenanceUrl = new URL(baseUrl)
  maintenanceUrl.pathname = '/postgres'
  const withAdmin = async (body: (admin: postgres.Sql) => Promise<void>) => {
    const admin = postgres(maintenanceUrl.toString(), { max: 1, onnotice: () => {} })
    try {
      await body(admin)
    } finally {
      await admin.end()
    }
  }

  await withAdmin(async (admin) => {
    const sessions = await admin<{ pid: number; application_name: string }[]>`
      SELECT pid, application_name FROM pg_stat_activity WHERE datname = ${template}`
    if (sessions.length > 0) {
      throw new Error(
        `The integration template "${template}" has ${sessions.length} open connection(s) ` +
          `(${sessions.map((session) => `${session.pid} ${session.application_name || '?'}`).join(', ')}); ` +
          'close them before the run so each worker can clone it'
      )
    }
    const [{ version }] = await admin<{ version: number }[]>`
      SELECT current_setting('server_version_num')::int AS version`
    // FILE_COPY (PostgreSQL 15+) copies the template's files whole: faster than logging each
    // block for a schema-sized database.
    const strategy = version >= 150000 ? ' STRATEGY FILE_COPY' : ''
    for (const clone of clones) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${quoteIdentifier(clone)} WITH (FORCE)`)
      await admin.unsafe(
        `CREATE DATABASE ${quoteIdentifier(clone)} TEMPLATE ${quoteIdentifier(template)}${strategy}`
      )
    }
  })

  return async () => {
    if (process.env.INTEGRATION_KEEP_WORKER_DATABASES === 'true') return
    await withAdmin(async (admin) => {
      for (const clone of clones) {
        await admin.unsafe(`DROP DATABASE IF EXISTS ${quoteIdentifier(clone)} WITH (FORCE)`)
      }
    })
  }
}

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}
