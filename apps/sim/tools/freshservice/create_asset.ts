import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_ASSET_PROPERTIES } from '@/tools/freshservice/outputs'
import {
  FRESHSERVICE_ASSET_PARAMS,
  FRESHSERVICE_WORKSPACE_PARAM,
  requireFreshserviceParams,
} from '@/tools/freshservice/params'
import type {
  FreshserviceAssetResponse,
  FreshserviceCreateAssetParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceAssetUser,
  freshserviceBody,
  freshserviceNumber,
  freshserviceObject,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceCreateAssetTool: ToolConfig<
  FreshserviceCreateAssetParams,
  FreshserviceAssetResponse
> = {
  id: 'freshservice_create_asset',
  name: 'Freshservice Create Asset',
  description:
    'Create an asset. For accounts created before 31 March 2026; newer accounts use the IT Asset Management API.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    ...requireFreshserviceParams(FRESHSERVICE_ASSET_PARAMS, ['name', 'assetTypeId']),
    workspaceId: FRESHSERVICE_WORKSPACE_PARAM,
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) => freshserviceUrl(params.domain, '/assets'),
    method: 'POST',
    body: (params) =>
      freshserviceBody({
        name: params.name,
        asset_type_id: freshserviceNumber(params.assetTypeId, 'assetTypeId'),
        asset_tag: params.assetTag,
        description: params.description,
        impact: params.impact,
        usage_type: params.usageType,
        ...freshserviceAssetUser(params),
        agent_id: freshserviceNumber(params.agentId, 'agentId'),
        group_id: freshserviceNumber(params.groupId, 'groupId'),
        department_id: freshserviceNumber(params.departmentId, 'departmentId'),
        location_id: freshserviceNumber(params.locationId, 'locationId'),
        assigned_on: params.assignedOn,
        type_fields: freshserviceObject(params.typeFields, 'typeFields'),
        end_of_life: params.endOfLife?.trim(),
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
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
