import { webhook } from '@sim/db/schema'
import { type SQL, sql } from 'drizzle-orm'

/**
 * SQL value that merges `updates` into `webhook.provider_config`; a key set to `undefined` is
 * removed. Assign it to `providerConfig` in an `update().set()`.
 *
 * Merging instead of writing a whole config keeps fields another writer changed meanwhile and
 * the unresolved `{{VAR}}` references a run's resolved copy no longer has. The column is `json`
 * (not `jsonb`), which has no merge operators, so the value is cast to `jsonb` for the `||`/`-`
 * merge and the result cast back to `json` for storage.
 */
export function mergedProviderConfigSql(updates: Record<string, unknown>): SQL {
  const defined: Record<string, unknown> = {}
  const removedKeys: string[] = []
  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined) removedKeys.push(key)
    else defined[key] = value
  }

  const merged = sql`COALESCE(${webhook.providerConfig}::jsonb, '{}'::jsonb) || ${JSON.stringify(defined)}::jsonb`
  const nextConfig =
    removedKeys.length > 0
      ? sql`(${merged}) - ARRAY[${sql.join(
          removedKeys.map((key) => sql`${key}`),
          sql`, `
        )}]::text[]`
      : merged
  return sql`(${nextConfig})::json`
}
