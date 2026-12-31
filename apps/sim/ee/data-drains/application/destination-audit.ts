import { toStringOrNull } from '@sim/utils/coerce'
import type { DestinationType } from '@/ee/data-drains/lib/types'

/** The settings of each destination that say where data goes, none of which can hold a secret. */
const AUDITED_DESTINATION_FIELDS: Record<DestinationType, readonly string[]> = {
  s3: ['bucket', 'region', 'prefix'],
  gcs: ['bucket', 'prefix'],
  azure_blob: ['accountName', 'containerName', 'prefix', 'endpointSuffix'],
  sentinel: ['ruleId', 'streamName', 'tenantId', 'clientId'],
  datadog: ['site', 'service'],
  splunk: ['index', 'sourcetype'],
  bigquery: ['projectId', 'datasetId', 'tableId'],
  snowflake: ['account', 'user', 'warehouse', 'database', 'schema', 'table', 'role'],
  webhook: [],
}

/** Which setting of a destination is a URL. */
const DESTINATION_URL_FIELDS: Partial<Record<DestinationType, string>> = {
  s3: 'endpoint',
  sentinel: 'endpoint',
  splunk: 'url',
  webhook: 'url',
}

/**
 * Where a drain sends its data, as an audit entry records it. A URL is reduced to its origin,
 * since a path or query string can carry a token.
 */
export function auditedDestination(
  type: DestinationType,
  config: Readonly<Record<string, unknown>>
): Record<string, string | null> {
  const destination: Record<string, string | null> = {}
  for (const field of AUDITED_DESTINATION_FIELDS[type]) {
    destination[field] = toStringOrNull(config[field])
  }
  const urlField = DESTINATION_URL_FIELDS[type]
  if (urlField) {
    const url = toStringOrNull(config[urlField])
    destination[urlField] = url && URL.canParse(url) ? new URL(url).origin : null
  }
  return destination
}
