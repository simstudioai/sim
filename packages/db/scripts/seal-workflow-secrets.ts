import { parseArgs } from 'node:util'
import { WORKFLOW_SECRET_TARGETS } from '@sim/db/sealed-json-backfill'
import { isSealingTarget, runSealingTarget } from '@sim/db/sealing-targets'
import { createLogger } from '@sim/logger'
import postgres from 'postgres'

const logger = createLogger('WorkflowSecretSealing', { enabled: true, logLevel: 'INFO' })
const REQUIRED_ACK = 'sealed-readers-deployed'
const MIGRATION_TARGETS = ['deployment_passwords', 'id_tokens_and_inbox_secrets']

const { values } = parseArgs({
  options: {
    target: { type: 'string' },
    unseal: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'expect-key-id': { type: 'string' },
    'after-id': { type: 'string' },
    'batch-size': { type: 'string' },
    'max-batch-mb': { type: 'string' },
  },
})

const targetName = values.target ?? ''
if (!isSealingTarget(targetName)) {
  throw new Error(
    `Pass --target with one of: ${[...MIGRATION_TARGETS, ...Object.keys(WORKFLOW_SECRET_TARGETS)].join(', ')}`
  )
}
if (!values['dry-run'] && !values['expect-key-id']) {
  throw new Error(
    'Pass --expect-key-id with the key id a dry run prints, which the fleet also logs at startup (`Workflow secret sealing`)'
  )
}

function positiveInteger(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`${name} must be a positive integer`)
  return parsed
}
const batchSize = positiveInteger('--batch-size', values['batch-size'])
const maxBatchMb = positiveInteger('--max-batch-mb', values['max-batch-mb'])

const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL
if (!url) throw new Error('Missing MIGRATION_DATABASE_URL or DATABASE_URL')
if (
  !values['dry-run'] &&
  !values.unseal &&
  process.env.WORKFLOW_SECRET_SEALING_ACK !== REQUIRED_ACK
) {
  throw new Error(
    `Set WORKFLOW_SECRET_SEALING_ACK=${REQUIRED_ACK} only once every app, realtime, and background ` +
      'task deployment runs a release that reads sealed workflow secrets'
  )
}
/**
 * The pass reads and writes unqualified tables, so the path is pinned with `pg_temp` last (a
 * session's temporary tables are otherwise searched first), and `options` is dropped because
 * `-c search_path=...` in it would override the pin. The pin is a startup parameter, which
 * PgBouncer rejects, so this needs a direct connection: `MIGRATION_DATABASE_URL`.
 */
const databaseUrl = new URL(url)
databaseUrl.searchParams.delete('options')
databaseUrl.searchParams.set('search_path', 'public, pg_temp')

const sql = postgres(databaseUrl.toString(), {
  max: 1,
  prepare: false,
  connect_timeout: 10,
  max_lifetime: null,
  connection: { application_name: 'sim-workflow-secret-sealing' },
})

try {
  const [schema] = await sql<{ schema: string | null }[]>`select current_schema() as schema`
  if (schema?.schema !== 'public') {
    throw new Error(
      `Refusing to run with current_schema() = ${schema?.schema ?? 'null'}, not public`
    )
  }
  const result = await runSealingTarget(sql, targetName, {
    mode: values.unseal ? 'unseal' : 'seal',
    expectedKeyId: values['expect-key-id'],
    dryRun: values['dry-run'],
    afterId: values['after-id'],
    batchSize,
    maxBatchBytes: maxBatchMb === undefined ? undefined : maxBatchMb * 1024 * 1024,
    statementTimeout: '120s',
    stopOnTimeout: true,
  })
  logger.info('Workflow secret sealing finished', result)
} finally {
  await sql.end()
}
