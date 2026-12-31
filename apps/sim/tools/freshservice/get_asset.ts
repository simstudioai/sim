import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_ASSET_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceAssetResponse,
  FreshserviceGetAssetParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceGetAssetTool: ToolConfig<
  FreshserviceGetAssetParams,
  FreshserviceAssetResponse
> = {
  id: 'freshservice_get_asset',
  name: 'Freshservice Get Asset',
  description:
    'Read an asset by its display ID. For accounts created before 31 March 2026; newer accounts use the IT Asset Management API.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    assetId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Asset display ID, such as 12',
    },
    includeTypeFields: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include the fields of its asset type; costs an extra API call',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, `/assets/${freshserviceId(params.assetId, 'assetId')}`, {
        include: params.includeTypeFields ? 'type_fields' : undefined,
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { asset: mapFreshservice(data.asset, FRESHSERVICE_ASSET_PROPERTIES) },
    }
  },
  outputs: {
    asset: { type: 'object', description: 'The asset', properties: FRESHSERVICE_ASSET_PROPERTIES },
  },
}
