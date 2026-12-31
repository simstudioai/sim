import { toStringOrNull } from '@sim/utils/coerce'
import { obj, propertyText, requiredId, requireGraphQlObject } from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type {
  MfgGetDesignParams,
  MfgGetDesignResponse,
} from '@/tools/autodesk_manufacturing_data_model/types'
import {
  MFG_DATA_MODEL_GRAPHQL_URL,
  MFG_REGION_PARAM,
  mfgHeaders,
  readMfgGraphQl,
} from '@/tools/autodesk_manufacturing_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const QUERY = `query GetItem($hubId: ID!, $itemId: ID!) {
  item(hubId: $hubId, itemId: $itemId) {
    __typename id name extensionType
    hub { id name }
    project { id name }
    ... on DesignItem {
      tipRootModel {
        id
        name { value }
        component { id name { value } partNumber { value } }
      }
    }
  }
}`

export const autodeskManufacturingDataModelGetDesignTool: ToolConfig<
  MfgGetDesignParams,
  MfgGetDesignResponse
> = {
  id: 'autodesk_manufacturing_data_model_get_design',
  name: 'Autodesk Manufacturing Data Model Get Design',
  description:
    "Get a Fusion item with its latest root model and that model's component (name, part number): the IDs the BOM, assembly, and physical-property operations take.",
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: MFG_REGION_PARAM,
    hubId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Hub ID the item lives in',
    },
    itemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Item ID from List Items (urn:adsk.wipprod:dm.lineage:...)',
    },
  },

  request: {
    url: MFG_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: mfgHeaders,
    body: (params) => ({
      query: QUERY,
      variables: {
        hubId: requiredId(params.hubId, 'Hub ID'),
        itemId: requiredId(params.itemId, 'Item ID'),
      },
    }),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const { data } = await readMfgGraphQl(response)
    const item = requireGraphQlObject(data, 'item', 'Item not found')
    const hub = obj(item, 'hub')
    const project = obj(item, 'project')
    const model = obj(item, 'tipRootModel')
    const component = obj(model, 'component')
    return {
      success: true,
      output: {
        type: toStringOrNull(item.__typename),
        id: toStringOrNull(item.id),
        name: toStringOrNull(item.name),
        extensionType: toStringOrNull(item.extensionType),
        hubId: toStringOrNull(hub?.id),
        hubName: toStringOrNull(hub?.name),
        projectId: toStringOrNull(project?.id),
        projectName: toStringOrNull(project?.name),
        modelId: toStringOrNull(model?.id),
        modelName: propertyText(model?.name),
        componentId: toStringOrNull(component?.id),
        componentName: propertyText(component?.name),
        partNumber: propertyText(component?.partNumber),
      },
    }
  },

  outputs: {
    type: {
      type: 'string',
      description: 'Item kind: DesignItem, DrawingItem, ConfiguredDesignItem, or BasicItem',
      nullable: true,
    },
    id: { type: 'string', description: 'Item ID' },
    name: { type: 'string', description: 'Item name', nullable: true },
    extensionType: { type: 'string', description: 'Item extension type', nullable: true },
    hubId: { type: 'string', description: 'Hub ID', nullable: true },
    hubName: { type: 'string', description: 'Hub name', nullable: true },
    projectId: { type: 'string', description: 'Project ID', nullable: true },
    projectName: { type: 'string', description: 'Project name', nullable: true },
    modelId: {
      type: 'string',
      description:
        'Latest root model ID (designs only); input to Get Assembly and Get Physical Properties',
      nullable: true,
    },
    modelName: { type: 'string', description: 'Root model name', nullable: true },
    componentId: {
      type: 'string',
      description: 'Root component ID (designs only); input to Get BOM',
      nullable: true,
    },
    componentName: { type: 'string', description: 'Root component name', nullable: true },
    partNumber: { type: 'string', description: 'Root component part number', nullable: true },
  },
}
