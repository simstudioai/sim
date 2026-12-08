import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import type {
  FoundryGetLatestPointParams,
  FoundryGetLatestPointResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  objectPath,
  objectTypeParam,
  ontologyParam,
  primaryKeyParam,
  segment,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryGetLatestPointTool: ToolConfig<
  FoundryGetLatestPointParams,
  FoundryGetLatestPointResponse
> = {
  id: 'palantir_foundry_get_latest_point',
  name: 'Palantir Foundry Get Latest Time Series Point',
  description: 'Get the most recent value of a time series property on a Foundry object.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    ontology: ontologyParam,
    objectType: objectTypeParam,
    primaryKey: primaryKeyParam,
    timeSeriesProperty: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'API name of the time series property on the object',
    },
  },
  request: {
    ...foundryGet,
    url: (params) =>
      foundryUrl(
        params.instanceUrl,
        `${objectPath(params)}/timeseries/${segment(params.timeSeriesProperty, 'timeSeriesProperty')}/lastPoint`
      ),
  },
  transformResponse: async (response) => {
    // A series with no points has no body.
    const body = await response.text()
    const point = body.trim() ? toRecord(JSON.parse(body)) : {}
    return {
      success: true,
      output: {
        point:
          'time' in point ? { time: toStringOrNull(point.time), value: point.value ?? null } : null,
      },
    }
  },
  outputs: {
    point: {
      type: 'object',
      description: 'Latest point; null when the series is empty',
      nullable: true,
      properties: {
        time: { type: 'string', description: 'ISO 8601 timestamp', nullable: true },
        value: { type: 'json', description: 'Number or text value', nullable: true },
      },
    },
  },
}
