import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import {
  CURSOR_PARAM,
  graphQlList,
  limitParam,
  num,
  obj,
  PAGINATION_OUTPUTS,
  pageLimit,
  paginationInput,
  propertyText,
  requiredId,
  requireGraphQlObject,
} from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type {
  MfgGetAssemblyParams,
  MfgGetAssemblyResponse,
} from '@/tools/autodesk_manufacturing_data_model/types'
import {
  MFG_DATA_MODEL_GRAPHQL_URL,
  MFG_REGION_PARAM,
  mfgHeaders,
  readMfgGraphQl,
} from '@/tools/autodesk_manufacturing_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** `Model.assemblyRelations` page-size range (a hint: a page can hold more or fewer rows). */
const MAX_ASSEMBLY_PAGE_SIZE = 250

const QUERY = `query GetAssembly($modelId: ID!, $depth: Int, $pagination: PaginationInput) {
  model(modelId: $modelId) {
    id name { value }
    assemblyRelations(depth: $depth, pagination: $pagination) {
      pagination { cursor pageSize }
      results {
        id createdOn isDistributedDesign toModelInstanceIndex
        fromModel { id name { value } }
        toModel { id name { value } }
      }
    }
  }
}`

function parseDepth(value: unknown): number | undefined {
  const text = typeof value === 'string' ? value.trim() : value
  if (text === undefined || text === null || text === '') return undefined
  const depth = typeof text === 'number' ? text : Number(text)
  if (!Number.isSafeInteger(depth) || depth < 0) {
    throw new Error('depth must be a whole number of 0 or more')
  }
  return depth
}

export const autodeskManufacturingDataModelGetAssemblyTool: ToolConfig<
  MfgGetAssemblyParams,
  MfgGetAssemblyResponse
> = {
  id: 'autodesk_manufacturing_data_model_get_assembly',
  name: 'Autodesk Manufacturing Data Model Get Assembly',
  description:
    "Get a model's assembly hierarchy: the parent-child occurrence relations between its models, one page at a time.",
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: MFG_REGION_PARAM,
    modelId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Model ID (the root model from Get Design)',
    },
    depth: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'How many assembly levels to return (default: the API default)',
    },
    cursor: CURSOR_PARAM,
    limit: limitParam(
      `Relations per page (1-${MAX_ASSEMBLY_PAGE_SIZE}, default ${MAX_ASSEMBLY_PAGE_SIZE}); a hint, so pages can be larger or smaller. Follow nextCursor until it is null`
    ),
  },

  request: {
    url: MFG_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: mfgHeaders,
    body: (params) => ({
      query: QUERY,
      variables: {
        modelId: requiredId(params.modelId, 'Model ID'),
        depth: parseDepth(params.depth),
        pagination: paginationInput(
          params.cursor,
          pageLimit(params.limit, 'limit', MAX_ASSEMBLY_PAGE_SIZE)
        ),
      },
    }),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const { data } = await readMfgGraphQl(response)
    const model = requireGraphQlObject(data, 'model', 'Model not found')
    const { results, nextCursor, pageSize } = graphQlList(model.assemblyRelations)
    return {
      success: true,
      output: {
        modelId: toStringOrNull(model.id),
        modelName: propertyText(model.name),
        relations: results.map((relation) => {
          const from = obj(relation, 'fromModel')
          const to = obj(relation, 'toModel')
          return {
            id: toStringOrNull(relation.id),
            createdOn: toStringOrNull(relation.createdOn),
            isDistributedDesign: toBooleanOrNull(relation.isDistributedDesign),
            toModelInstanceIndex: num(relation.toModelInstanceIndex),
            fromModelId: toStringOrNull(from?.id),
            fromModelName: propertyText(from?.name),
            toModelId: toStringOrNull(to?.id),
            toModelName: propertyText(to?.name),
          }
        }),
        nextCursor,
        pageSize,
      },
    }
  },

  outputs: {
    modelId: { type: 'string', description: 'Model ID' },
    modelName: { type: 'string', description: 'Model name', nullable: true },
    relations: {
      type: 'array',
      description: 'Assembly relations in this page (a page can be empty and still carry a cursor)',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Relation ID' },
          createdOn: {
            type: 'string',
            description: 'When the relation was created',
            nullable: true,
          },
          isDistributedDesign: {
            type: 'boolean',
            description: 'Whether the child is an external (distributed) design',
            nullable: true,
          },
          toModelInstanceIndex: {
            type: 'number',
            description: 'Occurrence index of the child model',
            nullable: true,
          },
          fromModelId: { type: 'string', description: 'Parent model ID', nullable: true },
          fromModelName: { type: 'string', description: 'Parent model name', nullable: true },
          toModelId: { type: 'string', description: 'Child model ID', nullable: true },
          toModelName: { type: 'string', description: 'Child model name', nullable: true },
        },
      },
    },
    ...PAGINATION_OUTPUTS,
  },
}
