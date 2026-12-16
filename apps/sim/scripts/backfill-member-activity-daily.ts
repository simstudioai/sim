#!/usr/bin/env bun

/**
 * Backfill `organization_member_activity_daily` from the history Sim already keeps, so adoption
 * shows the months before the live recorder shipped.
 *
 * - Assistant, agent and Slack days come from the person's own chat questions in
 *   `copilot_messages` (see `lib/organizations/member-activity/backfill.ts` for what counts). A
 *   Search MCP `chat` question is indistinguishable from an in-app Assistant question here, so
 *   it counts as `assistant`; v2 Chat API turns count as `agent`, as the live recorder counts them.
 * - Search MCP days come from `organization_search_mcp_invocation` (rate-limited calls excluded).
 * - The Search page and workflow runs kept no per-person history, so they start at the deploy.
 *
 * Only members of the organization are counted, as the live recorder counts them. Each UTC day in
 * `[--since, --before)` is replaced by its current count in one transaction, so the script is
 * idempotent, resumable by day, and drops counts whose source rows are gone. `--before` must be
 * the first day the live recorder counted whole (the day after the deploy); a day it already
 * counts must not be backfilled.
 *
 * Usage:
 *   cd apps/sim && DATABASE_URL=... bun scripts/backfill-member-activity-daily.ts \
 *     --before=YYYY-MM-DD [--since=YYYY-MM-DD] [--dry-run] [--pause-ms=200]
 */

import { parseArgs } from 'node:util'
import { createLogger } from '@sim/logger'
import { sleep } from '@sim/utils/helpers'
import {
  backfillDays,
  backfillMemberActivityDay,
} from '@/lib/organizations/member-activity/backfill'
import { ADOPTION_HISTORY_RETENTION_DAYS } from '@/lib/organizations/member-activity/retention'

const logger = createLogger('MemberActivityBackfill', { enabled: true, logLevel: 'INFO' })

const DAY_MS = 86_400_000

function parseDay(name: string, raw: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new Error(`--${name} must be YYYY-MM-DD`)
  const day = new Date(`${raw}T00:00:00.000Z`)
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== raw)
    throw new Error(`--${name} must be a calendar date`)
  return day
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      before: { type: 'string' },
      since: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'pause-ms': { type: 'string' },
    },
  })
  if (!values.before) throw new Error('--before is required: the first day the recorder counted')
  const before = parseDay('before', values.before)
  const since = values.since
    ? parseDay('since', values.since)
    : new Date(before.getTime() - ADOPTION_HISTORY_RETENTION_DAYS * DAY_MS)
  if (since >= before) throw new Error('--since must be before --before')
  const dryRun = values['dry-run']
  const pauseMs = Number.parseInt(values['pause-ms'] ?? '200', 10)

  const countKey = dryRun ? 'wouldWrite' : 'written'
  let rows = 0
  for (const day of backfillDays(since, before)) {
    rows += await backfillMemberActivityDay(day, dryRun)
    logger.info('Backfilled day', { day, [countKey]: rows })
    await sleep(pauseMs)
  }

  logger.info('Backfill complete', { [countKey]: rows })
  process.exit(0)
}

main().catch((error) => {
  logger.error('Backfill failed', { error })
  process.exit(1)
})
