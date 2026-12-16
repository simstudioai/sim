import { parseArgs } from 'node:util'
import {
  backfillSealedJsonColumn,
  WORKFLOW_SECRET_TARGETS,
  workflowSecretTarget,
} from '@sim/db/sealed-json-backfill'
import { createLogger } from '@sim/logger'
import postgres from 'postgres'

const logger = createLogger('WorkflowSecretSealing', { enabled: true, logLevel: 'INFO' })
const REQUIRED_ACK = 'sealed-readers-deployed'

const { values } = parseArgs({
  options: {
    target: { type: 'string' },
    unseal: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'expect-key-id': { type: 'string' },
    'after-id': { type: 'string' },
  },
})

const target = workflowSecretTarget(values.target ?? '')
if (!target) {
  throw new Error(`Pass --target with one of: ${Object.keys(WORKFLOW_SECRET_TARGETS).join(', ')}`)
}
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

/** The pass reads and writes unqualified tables, so a URL-supplied path cannot redirect it. */
const databaseUrl = new URL(url)
databaseUrl.searchParams.set('search_path', 'public, pg_temp')

const sql = postgres(databaseUrl.toString(), {
  max: 1,
  prepare: false,
  connect_timeout: 10,
  max_lifetime: null,
  connection: { application_name: 'sim-workflow-secret-sealing' },
})

try {
  const result = await backfillSealedJsonColumn(sql, target, {
    mode: values.unseal ? 'unseal' : 'seal',
    expectedKeyId: values['expect-key-id'],
    dryRun: values['dry-run'],
    afterId: values['after-id'],
  })
  logger.info('Workflow secret sealing finished', { target: values.target, ...result })
} finally {
  await sql.end()
}
