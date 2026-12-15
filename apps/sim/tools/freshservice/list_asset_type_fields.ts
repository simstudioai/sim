import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_ASSET_FIELD_SECTION_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListAssetTypeFieldsParams,
  FreshserviceSectionsResponse,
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

export const freshserviceListAssetTypeFieldsTool: ToolConfig<
  FreshserviceListAssetTypeFieldsParams,
  FreshserviceSectionsResponse
> = {
  id: 'freshservice_list_asset_type_fields',
  name: 'Freshservice List Asset Type Fields',
  description: 'List the fields of an asset type, grouped by section.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    assetTypeId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Asset type ID',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/asset_types/${freshserviceId(params.assetTypeId, 'assetTypeId')}/fields`
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        sections: toArray(data.asset_type_fields).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_ASSET_FIELD_SECTION_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    sections: {
      type: 'array',
      description: 'Field sections',
      items: { type: 'object', properties: FRESHSERVICE_ASSET_FIELD_SECTION_PROPERTIES },
    },
  },
}
