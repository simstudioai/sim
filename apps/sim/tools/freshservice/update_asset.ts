import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_ASSET_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceAssetResponse,
  FreshserviceUpdateAssetParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceBody,
  freshserviceId,
  freshserviceNumber,
  freshserviceObject,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceUpdateAssetTool: ToolConfig<
  FreshserviceUpdateAssetParams,
  FreshserviceAssetResponse
> = {
  id: 'freshservice_update_asset',
  name: 'Freshservice Update Asset',
  description:
    'Change the fields of an asset. Fields left out stay as they are. For accounts created before 31 March 2026; newer accounts use the IT Asset Management API.',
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
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Asset name',
    },
    assetTypeId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Asset type ID, from List Asset Types',
    },
    assetTag: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Asset tag',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Description',
    },
    impact: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'low, medium or high',
    },
    usageType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'permanent or loaner',
    },
    userId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID of the person using it',
    },
    agentId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID of the agent managing it',
    },
    groupId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the group managing it',
    },
    departmentId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Department ID',
    },
    locationId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Location ID',
    },
    assignedOn: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'When it was assigned (ISO 8601)',
    },
    typeFields: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Fields of its asset type, such as {"serial_number_25": "SN1"}, from List Asset Type Fields',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(params.domain, `/assets/${freshserviceId(params.assetId, 'assetId')}`),
    method: 'PUT',
    body: (params) =>
      freshserviceBody({
        name: params.name,
        asset_type_id: freshserviceNumber(params.assetTypeId, 'assetTypeId'),
        asset_tag: params.assetTag,
        description: params.description,
        impact: params.impact,
        usage_type: params.usageType,
        user_id: freshserviceNumber(params.userId, 'userId'),
        agent_id: freshserviceNumber(params.agentId, 'agentId'),
        group_id: freshserviceNumber(params.groupId, 'groupId'),
        department_id: freshserviceNumber(params.departmentId, 'departmentId'),
        location_id: freshserviceNumber(params.locationId, 'locationId'),
        assigned_on: params.assignedOn,
        type_fields: freshserviceObject(params.typeFields, 'typeFields'),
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
