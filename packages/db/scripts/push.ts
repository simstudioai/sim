import { fileURLToPath } from 'node:url'
import { createLogger } from '@sim/logger'
import { getPostgresErrorCode } from '@sim/utils/errors'
import postgres, { type Sql } from 'postgres'

const logger = createLogger('DatabasePush')
const RECONCILIATION_COMMANDS = [
  ['bun', '--env-file=.env', 'run', './scripts/reconcile-file-ownership.ts'],
  ['bun', '--env-file=.env', 'run', './scripts/reconcile-project-membership.ts'],
  ['bun', '--env-file=.env', 'run', './scripts/reconcile-credential-group-resource-policies.ts'],
  ['bun', '--env-file=.env', 'run', './scripts/reconcile-oauth-provider.ts'],
  ['bun', '--env-file=.env', 'run', './scripts/apply-dev-table-triggers.ts'],
  ['bun', '--env-file=.env', 'run', './scripts/apply-organization-webhook-triggers.ts'],
  ['bun', '--env-file=.env', 'run', './scripts/apply-usage-log-cost-triggers.ts'],
  ['bun', '--env-file=.env', 'run', './script-migrations/0016_backfill_search_vectors.ts'],
  ['bun', '--env-file=.env', 'run', './script-migrations/0021_embedding_search_connector.ts'],
  ['bun', '--env-file=.env', 'run', './script-migrations/0024_knowledge_projection_async.ts'],
  ['bun', '--env-file=.env', 'run', './script-migrations/0026_user_table_schema_for_write.ts'],
  ['bun', '--env-file=.env', 'run', './script-migrations/0030_retire_keyword_writers.ts'],
  ['bun', '--env-file=.env', 'run', './script-migrations/0031_drop_keyword_tin.ts'],
]

/** Names the one non-local host a push may target. */
const ALLOW_HOST_ENV = 'SIM_DB_PUSH_ALLOW_HOST'

/** A host as {@link remotePushHosts} compares it: lowercase, an IPv6 address without its brackets. */
function normalizeHost(host: string): string {
  return host
    .trim()
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
}

/**
 * Every host a push could reach that is not a loopback address or a Unix socket. Push reconciles
 * the database straight to `schema.ts`, and `--force` drops whatever the schema no longer declares,
 * so a remote target must be named in {@link ALLOW_HOST_ENV}. Naming the host, rather than setting a
 * flag, keeps an override meant for one database from reaching another through a stray `.env`. Every
 * place a client may take the host from counts: the URL's host, its `host` parameter, and `PGHOST`
 * when the URL names none.
 */
function remotePushHosts(url: URL): string[] {
  const candidates = [url.hostname || process.env.PGHOST || '', ...url.searchParams.getAll('host')]
  return candidates
    .map(normalizeHost)
    .filter(
      (host) =>
        !(
          host === '' ||
          host.startsWith('/') ||
          host === 'localhost' ||
          host.endsWith('.localhost') ||
          host === '::1' ||
          /^127(?:\.\d{1,3}){3}$/.test(host)
        )
    )
}

/** Reads, on the fence session, whether `--prepare` left a Project bootstrap for this push to finish. */
type ProjectBootstrapProbe = () => Promise<boolean>

/** Fences preparation, Drizzle and reconcilers from a concurrent migration run. */
async function withMigrationFence(
  run: (signal: AbortSignal, projectBootstrapPending: ProjectBootstrapProbe) => Promise<number>
): Promise<number> {
  const rawUrl = process.env.DATABASE_URL
  if (!rawUrl) {
    logger.error('DATABASE_URL is required for schema push')
    return 1
  }
  const abort = new AbortController()
  let sql: Sql | undefined
  try {
    const url = new URL(rawUrl)
    const allowHost = normalizeHost(process.env[ALLOW_HOST_ENV] ?? '')
    // Project reconciliation and the script migrations connect to MIGRATION_DATABASE_URL when set.
    const migrationUrl = process.env.MIGRATION_DATABASE_URL
    const remoteHost = [url, ...(migrationUrl ? [new URL(migrationUrl)] : [])]
      .flatMap(remotePushHosts)
      .find((host) => host !== allowHost)
    if (remoteHost) {
      logger.error('Refusing to push schema to a non-local database', {
        host: remoteHost,
        override: `${ALLOW_HOST_ENV}=${remoteHost}`,
      })
      return 1
    }
    for (const parameter of ['application_name', 'statement_timeout', 'lock_timeout', 'options']) {
      url.searchParams.delete(parameter)
    }
    sql = postgres(url.toString(), {
      max: 1,
      prepare: false,
      connect_timeout: 5,
      max_lifetime: null,
      connection: { application_name: 'sim-db-push', statement_timeout: 2_000, lock_timeout: 100 },
      onnotice: () => undefined,
      onclose: () => abort.abort(),
    })
    return (await sql.begin('isolation level read committed read only', async (tx) => {
      // Simple protocol closes SELECT portals so concurrent index builds do not wait on their snapshots.
      const [lock] = await tx<{ migration: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(4961002270::bigint) AS migration`.simple()
      if (!lock.migration) {
        logger.error('A migration is running; retry schema push later')
        return 1
      }
      return run(abort.signal, async () => {
        const [state] = await tx<{ pending: boolean }[]>`
          SELECT to_regclass('public.project_membership_rollout') IS NOT NULL AS pending`.simple()
        return state.pending
      })
    })) as number
  } catch (error) {
    logger.error(
      abort.signal.aborted
        ? 'Schema-push lock connection closed; stopped all commands'
        : 'Schema push stopped',
      { code: getPostgresErrorCode(error) }
    )
    return 1
  } finally {
    await sql?.end({ timeout: 1 }).catch(() => undefined)
  }
}

/**
 * Push treats additions and removals as distinct objects by default. The pinned
 * Drizzle patch reads this policy only in the push subprocess; generation keeps
 * its ordinary rename prompts. --interactive-renames opts back into that chooser.
 * --force remains the independent approval for data-loss statements.
 */
export async function runPush(args: string[]): Promise<number> {
  const interactiveRenames = args.includes('--interactive-renames')
  const help = args.includes('--help') || args.includes('-h')
  if (help) {
    logger.info('Use --interactive-renames in a terminal to choose intentional renames.')
  }
  if (interactiveRenames && !help && (!process.stdin.isTTY || !process.stdout.isTTY)) {
    logger.error(
      '--interactive-renames requires a terminal; use the default create/drop policy in CI.'
    )
    return 1
  }

  async function runCommands(
    signal?: AbortSignal,
    projectBootstrapPending?: ProjectBootstrapProbe
  ): Promise<number> {
    async function runCommand(
      command: string[],
      env: Record<string, string> = {}
    ): Promise<number> {
      signal?.throwIfAborted()
      const child = Bun.spawn(command, {
        env: {
          ...process.env,
          SIM_DB_PUSH_RENAME_MODE: interactiveRenames ? 'prompt' : 'create',
          ...env,
        },
        stdin: 'inherit',
        stdout: 'inherit',
        stderr: 'inherit',
        signal,
        killSignal: 'SIGKILL',
      })
      const code = await child.exited
      signal?.throwIfAborted()
      return code
    }

    if (!help) {
      const projectCode = await runCommand([
        'bun',
        '--env-file=.env',
        'run',
        './scripts/reconcile-project-membership.ts',
        '--prepare',
      ])
      if (projectCode !== 0) return projectCode
      const code = await runCommand([
        'bun',
        '--env-file=.env',
        'run',
        './scripts/prepare-push.ts',
        ...(args.includes('--force') ? ['--force'] : []),
      ])
      if (code !== 0) return code
    }
    const pushArgs = args.filter((arg) => arg !== '--interactive-renames')
    // Launch the installed CLI directly so losing the fence also terminates its database connection.
    const cli = fileURLToPath(new URL('bin.cjs', import.meta.resolve('drizzle-kit')))
    const drizzlePush = ['bun', cli, 'push', '--config=./drizzle.config.ts', ...pushArgs]
    if (!help && process.env.SIM_DEV_DB_PUSH === '1' && (await projectBootstrapPending?.())) {
      /** The Project migration reads columns an older database gains only from this push. */
      const code = await runCommand(drizzlePush, { SIM_DB_PUSH_PROJECT_BOOTSTRAP: '1' })
      if (code !== 0) return code
      const bootstrapCode = await runCommand([
        'bun',
        '--env-file=.env',
        'run',
        './scripts/reconcile-project-membership.ts',
        '--bootstrap',
      ])
      if (bootstrapCode !== 0) return bootstrapCode
    }
    const exitCode = await runCommand(drizzlePush)
    if (exitCode !== 0 || help) return exitCode

    for (const command of RECONCILIATION_COMMANDS) {
      const code = await runCommand(command)
      if (code !== 0) return code
    }
    return 0
  }
  return help ? runCommands() : withMigrationFence(runCommands)
}

if (import.meta.main) {
  process.exit(await runPush(process.argv.slice(2)))
}
