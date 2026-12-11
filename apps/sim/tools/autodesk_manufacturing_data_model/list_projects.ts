import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import {
  CURSOR_PARAM,
  graphQlList,
  limitParam,
  obj,
  optionalText,
  PAGINATION_OUTPUTS,
  pageLimit,
  paginationInput,
  requiredId,
  requireGraphQlObject,
} from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type {
  MfgListProjectsParams,
  MfgListProjectsResponse,
} from '@/tools/autodesk_manufacturing_data_model/types'
import {
  MFG_DATA_MODEL_GRAPHQL_URL,
  MFG_REGION_PARAM,
  mfgHeaders,
  readMfgGraphQl,
} from '@/tools/autodesk_manufacturing_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const QUERY = `query GetProjects($hubId: ID!, $filter: ProjectFilterInput, $pagination: PaginationInput) {
  projects(hubId: $hubId, filter: $filter, pagination: $pagination) {
    pagination { cursor pageSize }
    results { id name isArchived projectStatus fusionWebUrl alternativeIdentifiers { dataManagementAPIProjectId } }
  }
}`

/** `ProjectFilterInput.archived`: a boolean or 'true'/'false'; blank sends no filter. */
function parseArchived(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  const text = optionalText(value)?.toLowerCase()
  if (!text) return undefined
  if (text === 'true') return true
  if (text === 'false') return false
  throw new Error('archived must be true, false, or empty')
}

export const autodeskManufacturingDataModelListProjectsTool: ToolConfig<
  MfgListProjectsParams,
  MfgListProjectsResponse
> = {
  id: 'autodesk_manufacturing_data_model_list_projects',
  name: 'Autodesk Manufacturing Data Model List Projects',
  description:
    'List the projects in a Fusion hub, one page at a time, optionally by exact name or archived status.',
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
      description: 'Hub ID from List Hubs (urn:adsk.ace:prod.scope:...)',
    },
    projectName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Return only the project with exactly this name',
    },
    archived: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Archived status to keep: true for only archived projects, false for only active ones; empty sends no filter (API default)',
    },
    cursor: CURSOR_PARAM,
    limit: limitParam('Projects per page'),
  },

  request: {
    url: MFG_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: mfgHeaders,
    body: (params) => {
      const name = optionalText(params.projectName)
      const archived = parseArchived(params.archived)
      const filter = {
        ...(name ? { name } : {}),
        ...(archived !== undefined ? { archived } : {}),
      }
      return {
        query: QUERY,
        variables: {
          hubId: requiredId(params.hubId, 'Hub ID'),
          filter: Object.keys(filter).length > 0 ? filter : undefined,
          pagination: paginationInput(params.cursor, pageLimit(params.limit, 'limit')),
        },
      }
    },
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const { data } = await readMfgGraphQl(response)
    const { results, nextCursor, pageSize } = graphQlList(
      requireGraphQlObject(data, 'projects', 'Hub not found')
    )
    return {
      success: true,
      output: {
        projects: results.map((project) => ({
          id: toStringOrNull(project.id),
          name: toStringOrNull(project.name),
          isArchived: toBooleanOrNull(project.isArchived),
          projectStatus: toStringOrNull(project.projectStatus),
          fusionWebUrl: toStringOrNull(project.fusionWebUrl),
          dataManagementProjectId: toStringOrNull(
            obj(project, 'alternativeIdentifiers')?.dataManagementAPIProjectId
          ),
        })),
        nextCursor,
        pageSize,
      },
    }
  },

  outputs: {
    projects: {
      type: 'array',
      description: 'Projects in this page',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Project ID (urn:adsk.workspace:prod.project:...)' },
          name: { type: 'string', description: 'Project name', nullable: true },
          isArchived: {
            type: 'boolean',
            description: 'Whether the project is archived',
            nullable: true,
          },
          projectStatus: { type: 'string', description: 'ACTIVE or INACTIVE', nullable: true },
          fusionWebUrl: {
            type: 'string',
            description: 'Link to the project in Fusion',
            nullable: true,
          },
          dataManagementProjectId: {
            type: 'string',
            description: 'The same project in the Data Management API',
            nullable: true,
          },
        },
      },
    },
    ...PAGINATION_OUTPUTS,
  },
}
