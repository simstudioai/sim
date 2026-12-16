import { webhook } from '@sim/db/schema'
import { sealWorkflowSecrets } from '@sim/db/sealed-json'
import { type SQL, sql } from 'drizzle-orm'

/**
 * SQL value that merges `updates` into `webhook.provider_config`; a key set to `undefined` is
 * removed. Assign it to `providerConfig` in an `update().set()`.
 *
 * Merging instead of writing a whole config keeps fields another writer changed meanwhile and
 * the unresolved `{{VAR}}` references a run's resolved copy no longer has. The column is `json`
 * (not `jsonb`), which has no merge operators, so the value is cast to `jsonb` for the `||`/`-`
 * merge and the result cast back to `json` for storage. The merge writes past the column's codec,
 * so `updates` is sealed here as the column would seal it.
 */
export function mergedProviderConfigSql(updates: Record<string, unknown>): SQL {
  const defined: Record<string, unknown> = {}
  const removedKeys: string[] = []
  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined) removedKeys.push(key)
    else defined[key] = value
  }

  const sealed = sealWorkflowSecrets(defined, 'webhookConfig')
  const merged = sql`COALESCE(${webhook.providerConfig}::jsonb, '{}'::jsonb) || ${JSON.stringify(sealed)}::jsonb`
  const nextConfig =
    removedKeys.length > 0
      ? sql`(${merged}) - ARRAY[${sql.join(
          removedKeys.map((key) => sql`${key}`),
          sql`, `
        )}]::text[]`
      : merged
  return sql`(${nextConfig})::json`
}
