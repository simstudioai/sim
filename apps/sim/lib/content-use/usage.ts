import { contentUseTracking } from '@sim/db/schema'
import { type SQL, sql } from 'drizzle-orm'

/** The one `content_use_tracking` row, which says when recording began. */
export const CONTENT_USE_TRACKER_ID = 'content-use'

/**
 * Whether an item was used, as SQL giving `used`, `never_used` or `not_tracked`. Without a
 * recorded use, only an item created after recording began is known to be unused; an older one may
 * have been used before. `createdAt` is a UTC timestamp without time zone.
 */
export function contentUsage(lastUsedAt: SQL, createdAt: SQL): SQL {
  return sql`CASE
    WHEN ${lastUsedAt} IS NOT NULL THEN 'used'
    WHEN ${createdAt} >= (SELECT ${contentUseTracking.trackingStartedAt} AT TIME ZONE 'UTC'
      FROM ${contentUseTracking} WHERE ${contentUseTracking.id} = ${CONTENT_USE_TRACKER_ID})
      THEN 'never_used'
    ELSE 'not_tracked' END`
}
