import { filterUndefined, toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type {
  KlaviyoQueryMetricAggregatesParams,
  KlaviyoQueryMetricAggregatesResponse,
} from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  klaviyoHeaders,
  klaviyoOptionalText,
  klaviyoTrimmed,
  klaviyoUrl,
  parseKlaviyoList,
  requireKlaviyoList,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Extra filters may contain commas inside a condition (`equals(URL,"a,b")`), so a string is read
 * only as a JSON array or a single condition, never split on commas.
 */
function parseAdditionalFilters(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (Array.isArray(value)) return parseKlaviyoList(value)
  if (typeof value !== 'string') throw new Error('additionalFilters must be an array of strings')
  const trimmed = value.trim()
  if (!trimmed) return []
  return trimmed.startsWith('[') ? parseKlaviyoList(trimmed) : [trimmed]
}

/** @see https://developers.klaviyo.com/en/reference/query_metric_aggregates */
function buildAggregateBody(params: KlaviyoQueryMetricAggregatesParams): Record<string, unknown> {
  const startDate = klaviyoTrimmed(params.startDate)
  const endDate = klaviyoTrimmed(params.endDate)
  if (!startDate || !endDate) throw new Error('startDate and endDate are required')
  const by = parseKlaviyoList(params.by)
  return {
    data: {
      type: 'metric-aggregate',
      attributes: filterUndefined({
        metric_id: klaviyoTrimmed(params.metricId),
        measurements: requireKlaviyoList(params.measurements, 'measurements', 3),
        filter: [
          `greater-or-equal(datetime,${startDate})`,
          `less-than(datetime,${endDate})`,
          ...parseAdditionalFilters(params.additionalFilters),
        ],
        interval: klaviyoOptionalText(params.interval),
        by: by.length > 0 ? by : undefined,
        timezone: klaviyoOptionalText(params.timezone),
        page_size: typeof params.pageSize === 'number' ? params.pageSize : undefined,
        sort: klaviyoOptionalText(params.sort),
      }),
    },
  }
}

/** @see https://developers.klaviyo.com/en/reference/query_metric_aggregates */
export const klaviyoQueryMetricAggregatesTool: ToolConfig<
  KlaviyoQueryMetricAggregatesParams,
  KlaviyoQueryMetricAggregatesResponse
> = {
  id: 'klaviyo_query_metric_aggregates',
  name: 'Klaviyo Query Metric Aggregates',
  description:
    'Count, sum, or count unique profiles for a metric over a time range, grouped by interval and optionally by dimensions such as campaign, flow, or message. Returns at most Page Size rows (500 by default). For numbers that match the Klaviyo reporting UI, Klaviyo recommends its Reporting API.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    metricId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the metric to aggregate (custom metrics are not supported)',
    },
    measurements: {
      type: 'array',
      items: { type: 'string' },
      required: true,
      visibility: 'user-or-llm',
      description:
        'What to measure: count, sum_value, and/or unique, as an array or comma-separated list',
    },
    startDate: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Start of the range, inclusive, in ISO 8601 (e.g. 2024-01-01T00:00:00)',
    },
    endDate: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'End of the range, exclusive, in ISO 8601 (e.g. 2024-02-01T00:00:00)',
    },
    interval: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Bucket size: hour, day, week, or month. Defaults to day.',
    },
    by: {
      type: 'array',
      items: { type: 'string' },
      required: false,
      visibility: 'user-or-llm',
      description:
        'Dimensions to group by, as an array or comma-separated list, e.g. $message, $flow, $attributed_channel, Campaign Name, List, URL',
    },
    additionalFilters: {
      type: 'array',
      items: { type: 'string' },
      required: false,
      visibility: 'user-or-llm',
      description:
        'More filter conditions beyond the date range, as an array of strings, e.g. ["equals($message,\\"01GMRWDSA0ARTAKE1SFX8JGXAY\\")"]',
    },
    timezone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'IANA time zone for the query (e.g. America/New_York). Defaults to UTC.',
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum rows of results. Defaults to 500.',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Sort key: a grouping dimension or a measurement (count, sum_value, unique); prefix with "-" for descending (e.g. -count)',
    },
  },
  request: {
    url: () => klaviyoUrl('/metric-aggregates'),
    method: 'POST',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: buildAggregateBody,
  },
  transformResponse: async (response) => {
    const attributes = toRecord(toRecord(toRecord(await response.json()).data).attributes)
    return {
      success: true,
      output: {
        dates: toArray(attributes.dates).filter((date): date is string => typeof date === 'string'),
        data: toArray(attributes.data).map((row) => {
          const record = toRecord(row)
          return {
            dimensions: toArray(record.dimensions).filter(
              (dimension): dimension is string => typeof dimension === 'string'
            ),
            measurements: toRecord(record.measurements),
          }
        }),
      },
    }
  },
  outputs: {
    dates: {
      type: 'array',
      description: 'Dates of the query range, one per interval',
      items: { type: 'string', description: 'Date-time' },
    },
    data: {
      type: 'array',
      description: 'One row per combination of grouping dimensions',
      items: {
        type: 'json',
        properties: {
          dimensions: {
            type: 'array',
            description: 'Values of the grouping dimensions for this row',
            items: { type: 'string', description: 'Dimension value' },
          },
          measurements: {
            type: 'json',
            description:
              'Each requested measurement (count, sum_value, unique) mapped to its values, one per date',
          },
        },
      },
    },
  },
}
