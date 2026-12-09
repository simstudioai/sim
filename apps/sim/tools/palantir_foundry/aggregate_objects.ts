import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import type {
  FoundryAggregateObjectsParams,
  FoundryAggregateObjectsResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryOAuth,
  foundryReadPost,
  foundryUrl,
  longOrNull,
  objectsPath,
  objectTypeParam,
  ontologyParam,
  optionalJsonObject,
  optionalJsonObjects,
  readRecord,
  requiredJsonObjects,
  whereParam,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryAggregateObjectsTool: ToolConfig<
  FoundryAggregateObjectsParams,
  FoundryAggregateObjectsResponse
> = {
  id: 'palantir_foundry_aggregate_objects',
  name: 'Palantir Foundry Aggregate Objects',
  description:
    'Count, sum, or average Foundry objects of one type, optionally filtered and grouped.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    ontology: ontologyParam,
    objectType: objectTypeParam,
    aggregation: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Array of metrics, e.g. [{"type":"count","name":"total"},{"type":"avg","field":"cost","name":"avgCost"}]. Types: count, sum, avg, min, max, approximateDistinct, exactDistinct, approximatePercentile',
    },
    groupBy: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Array of groupings, e.g. [{"type":"exact","field":"status"}] or [{"type":"duration","field":"createdAt","value":1,"unit":"MONTHS"}]. Types: exact, duration, fixedWidth, ranges',
    },
    where: whereParam,
    accuracy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ALLOW_APPROXIMATE (default), or REQUIRE_ACCURATE to fail instead of estimating',
    },
  },
  request: {
    ...foundryReadPost,
    url: (params) => foundryUrl(params.instanceUrl, `${objectsPath(params)}/aggregate`),
    body: (params) => ({
      aggregation: requiredJsonObjects(params.aggregation, 'aggregation'),
      groupBy: optionalJsonObjects(params.groupBy, 'groupBy'),
      where: optionalJsonObject(params.where, 'where'),
      accuracy: params.accuracy || undefined,
    }),
  },
  transformResponse: async (response) => {
    const body = await readRecord(response)
    const groups = Array.isArray(body.data) ? body.data.map(toRecord) : []
    return {
      success: true,
      output: {
        groups: groups.map((item) => ({
          group: toRecord(item.group),
          metrics: Array.isArray(item.metrics)
            ? item.metrics
                .map(toRecord)
                .map((metric) => ({ name: String(metric.name), value: metric.value ?? null }))
            : [],
        })),
        accuracy: toStringOrNull(body.accuracy),
        excludedItems: longOrNull(body.excludedItems),
      },
    }
  },
  outputs: {
    groups: {
      type: 'array',
      description: 'One entry per group, or a single entry when not grouped',
      items: {
        type: 'object',
        properties: {
          group: { type: 'json', description: 'Group values keyed by property API name' },
          metrics: {
            type: 'array',
            description: 'Metric results',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Metric name' },
                value: {
                  type: 'json',
                  description: 'Number, or a date string for date metrics',
                  nullable: true,
                },
              },
            },
          },
        },
      },
    },
    accuracy: { type: 'string', description: 'ACCURATE or APPROXIMATE', nullable: true },
    excludedItems: {
      type: 'number',
      description: 'Objects left out because there were too many groups',
      nullable: true,
    },
  },
}
