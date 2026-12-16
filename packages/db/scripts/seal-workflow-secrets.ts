import { parseArgs } from 'node:util'
import {
  backfillSealedTextColumn,
  ID_TOKEN_COLUMN,
  INBOX_SECRET_COLUMN,
} from '@sim/db/script-migrations/0040_seal_id_tokens_and_inbox_secrets'
import { workflowSecretSealingDisabledReason } from '@sim/db/sealed-json'
import {
  backfillSealedJsonColumn,
  WORKFLOW_SECRET_TARGETS,
  workflowSecretTarget,
} from '@sim/db/sealed-json-backfill'
import { accountTokenSealingDisabledReason } from '@sim/db/sealed-text'
import { createLogger } from '@sim/logger'
import postgres from 'postgres'

const logger = createLogger('WorkflowSecretSealing', { enabled: true, logLevel: 'INFO' })
const REQUIRED_ACK = 'sealed-readers-deployed'

/** Sealed text columns `migrate` seals; listed here so they can be unsealed or resealed by hand. */
const TEXT_TARGETS = { id_tokens: ID_TOKEN_COLUMN, inbox_secrets: INBOX_SECRET_COLUMN } as const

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
const jsonTarget = workflowSecretTarget(targetName)
const textTarget = Object.hasOwn(TEXT_TARGETS, targetName)
  ? TEXT_TARGETS[targetName as keyof typeof TEXT_TARGETS]
  : undefined
if (!jsonTarget && !textTarget) {
  throw new Error(
    `Pass --target with one of: ${[...Object.keys(WORKFLOW_SECRET_TARGETS), ...Object.keys(TEXT_TARGETS)].join(', ')}`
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
if (!values['dry-run'] && !values['expect-key-id']) {
  throw new Error(
    'Pass --expect-key-id with the key id the fleet logs at startup (a dry run prints this key id)'
  )
}
if (values.unseal && !values['dry-run']) {
  const stillSealing = jsonTarget
    ? !workflowSecretSealingDisabledReason() && 'ENCRYPT_WORKFLOW_SECRETS=false'
    : !accountTokenSealingDisabledReason() && 'ENCRYPT_ACCOUNT_TOKENS=false'
  if (stillSealing) {
    throw new Error(
      `Refusing to unseal: set ${stillSealing} here and on every app, realtime and worker first, or writers reseal what this opens`
    )
  }
}

/**
 * The pass reads and writes unqualified tables, so the path is pinned, and `options` is dropped
 * because `-c search_path=...` in it would override the pin.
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
  const mode = values.unseal ? 'unseal' : 'seal'
  const result = jsonTarget
    ? await backfillSealedJsonColumn(sql, jsonTarget, {
        mode,
        expectedKeyId: values['expect-key-id'],
        dryRun: values['dry-run'],
        afterId: values['after-id'],
        batchSize,
        maxBatchBytes: maxBatchMb === undefined ? undefined : maxBatchMb * 1024 * 1024,
        statementTimeout: '120s',
        stopOnTimeout: true,
      })
    : await backfillSealedTextColumn(sql, textTarget as NonNullable<typeof textTarget>, {
        mode,
        expectedKeyId: values['expect-key-id'],
        dryRun: values['dry-run'],
        batchSize,
      })
  logger.info('Workflow secret sealing finished', { target: targetName, ...result })
} finally {
  await sql.end()
}
