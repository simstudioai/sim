import { azureBlobDestination } from '@/lib/data-drains/destinations/azure-blob'
import { bigqueryDestination } from '@/lib/data-drains/destinations/bigquery'
import { datadogDestination } from '@/lib/data-drains/destinations/datadog'
import { gcsDestination } from '@/lib/data-drains/destinations/gcs'
import { s3Destination } from '@/lib/data-drains/destinations/s3'
import { sentinelDestination } from '@/lib/data-drains/destinations/sentinel'
import { snowflakeDestination } from '@/lib/data-drains/destinations/snowflake'
import { splunkDestination } from '@/lib/data-drains/destinations/splunk'
import { webhookDestination } from '@/lib/data-drains/destinations/webhook'
import type { DestinationType, DrainDestination } from '@/lib/data-drains/types'

export const DESTINATION_REGISTRY = {
  s3: s3Destination,
  gcs: gcsDestination,
  azure_blob: azureBlobDestination,
  sentinel: sentinelDestination,
  datadog: datadogDestination,
  splunk: splunkDestination,
  bigquery: bigqueryDestination,
  snowflake: snowflakeDestination,
  webhook: webhookDestination,
} as const satisfies Record<DestinationType, DrainDestination>

export function getDestination(type: DestinationType): DrainDestination {
  return DESTINATION_REGISTRY[type]
}
