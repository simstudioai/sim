import { resolveDbUrl } from '@sim/db'
import {
  type AuditOrganizationBackfillOptions,
  backfillAuditOrganizations,
} from '@sim/db/audit-organization-backfill'
import { task } from '@trigger.dev/sdk'
import postgres from 'postgres'

/** A run stops this long after it starts, well inside `maxDuration`, and returns where to resume. */
const RUN_BUDGET_MS = 2.5 * 60 * 60 * 1000

/**
 * Stores the organization of older audit entries on hosted Sim, whose table is too large for
 * `migrate`. Manual-only: never scheduled or dispatched by app code. While `done` is false, trigger
 * it again with `startBlock` set to `nextBlock`; then from the start until it updates nothing.
 */
export const backfillAuditOrganizationsTask = task({
  id: 'backfill-audit-organizations',
  machine: 'small-1x',
  maxDuration: 10_800,
  retry: { maxAttempts: 1 },
  queue: { name: 'backfill-audit-organizations', concurrencyLimit: 1 },
  run: async ({
    writtenBefore,
    ...options
  }: Omit<AuditOrganizationBackfillOptions, 'deadline' | 'writtenBefore'> & {
    writtenBefore: string
  }) => {
    const url = resolveDbUrl('DATABASE_URL', process.env.SIM_DB_ROLE?.trim() || 'web')
    if (!url) throw new Error('Missing DATABASE_URL environment variable')
    const sql = postgres(url, {
      max: 1,
      prepare: false,
      connect_timeout: 30,
      idle_timeout: 20,
      onnotice: () => {},
      connection: { application_name: 'sim-audit-organization-backfill' },
    })
    try {
      return await backfillAuditOrganizations(sql, {
        ...options,
        writtenBefore: new Date(writtenBefore),
        deadline: Date.now() + RUN_BUDGET_MS,
      })
    } finally {
      await sql.end({ timeout: 5 })
    }
  },
})
