import { usageLog } from '@sim/db/schema'
import { sql } from 'drizzle-orm'

/** Sponsored and ordinary paid periods may share bounds; trusted write-time provenance separates them. */
export function billingSourcePredicate(source?: string) {
  return source === 'sponsorship'
    ? sql`${usageLog.metadata}->>'billingPeriodSource' = 'sponsorship'`
    : sql`${usageLog.metadata}->>'billingPeriodSource' IS DISTINCT FROM 'sponsorship'`
}
