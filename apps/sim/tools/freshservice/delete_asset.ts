import type {
  FreshserviceAssetIdResponse,
  FreshserviceDeleteAssetParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceId,
  freshserviceUrl,
  parseFreshserviceId,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceDeleteAssetTool: ToolConfig<
  FreshserviceDeleteAssetParams,
  FreshserviceAssetIdResponse
> = {
  id: 'freshservice_delete_asset',
  name: 'Freshservice Delete Asset',
  description:
    'Move an asset to the trash. For accounts created before 31 March 2026; newer accounts use the IT Asset Management API.',
  version: '1.0.0',
  effect: 'write',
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
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(params.domain, `/assets/${freshserviceId(params.assetId, 'assetId')}`),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { assetId: parseFreshserviceId(params?.assetId) ?? '' },
  }),
  outputs: {
    assetId: { type: 'string', description: 'Display ID of the deleted asset' },
  },
}
