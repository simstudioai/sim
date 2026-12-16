import { toStringOrNull } from '@sim/utils/coerce'
import {
  CURSOR_PARAM,
  graphQlList,
  limitParam,
  num,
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
  AecListElementGroupsParams,
  AecListElementGroupsResponse,
} from '@/tools/autodesk_aec_data_model/types'
import {
  AEC_DATA_MODEL_GRAPHQL_URL,
  AEC_PAGE_LIMITS,
  AEC_REGION_PARAM,
  aecHeaders,
  readAecGraphQl,
} from '@/tools/autodesk_aec_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const ELEMENT_GROUP_SELECTION = `pagination { cursor pageSize }
    results {
      id
      name
      alternativeIdentifiers { fileUrn fileVersionUrn }
      version { versionNumber createdOn }
      lastModifiedOn
      parentFolder { id name }
    }`

const BY_PROJECT_QUERY = `query GetElementGroupsByProject($projectId: ID!, $filter: ElementGroupFilterInput, $pagination: PaginationInput) {
  elementGroupsByProject(projectId: $projectId, filter: $filter, pagination: $pagination) {
    ${ELEMENT_GROUP_SELECTION}
  }
}`

const BY_FOLDER_QUERY = `query GetElementGroupsByFolder($projectId: ID!, $folderId: ID!, $filter: ElementGroupFilterInput, $pagination: PaginationInput) {
  elementGroupsByFolder(projectId: $projectId, folderId: $folderId, filter: $filter, pagination: $pagination) {
    ${ELEMENT_GROUP_SELECTION}
  }
}`

export const autodeskAecDataModelListElementGroupsTool: ToolConfig<
  AecListElementGroupsParams,
  AecListElementGroupsResponse
> = {
  id: 'autodesk_aec_data_model_list_element_groups',
  name: 'Autodesk AEC Data Model List Element Groups',
  description:
    'List the element groups (one per extracted Revit model) in an AEC Data Model project or one of its folders, optionally filtered with an RSQL query.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: AEC_REGION_PARAM,
    projectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'AEC Data Model project ID from List Projects',
    },
    folderId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Folder ID (an element group's parentFolderId) to list only that folder's element groups; leave empty for the whole project",
    },
    filterQuery: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "RSQL filter on element group metadata, e.g. metadata.name=='Tower.rvt' or metadata.lastModifiedOn>=2026-01-01T00:00:00Z",
    },
    cursor: CURSOR_PARAM,
    limit: limitParam(`Element groups per page (1-${AEC_PAGE_LIMITS.elementGroups}, default 50)`),
  },

  request: {
    url: AEC_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: aecHeaders,
    body: (params) => {
      const query = optionalText(params.filterQuery)
      const folderId = optionalText(params.folderId)
      const variables = {
        projectId: requiredId(params.projectId, 'Project ID'),
        filter: query ? { query } : undefined,
        pagination: paginationInput(
          params.cursor,
          pageLimit(params.limit, 'limit', AEC_PAGE_LIMITS.elementGroups)
        ),
      }
      return folderId
        ? { query: BY_FOLDER_QUERY, variables: { ...variables, folderId } }
        : { query: BY_PROJECT_QUERY, variables }
    },
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response, params) => {
    const { data } = await readAecGraphQl(response)
    const { results, nextCursor, pageSize } = graphQlList(
      optionalText(params?.folderId)
        ? requireGraphQlObject(data, 'elementGroupsByFolder', 'Folder not found')
        : requireGraphQlObject(data, 'elementGroupsByProject', 'Project not found')
    )
    return {
      success: true,
      output: {
        elementGroups: results.map((group) => {
          const identifiers = obj(group, 'alternativeIdentifiers')
          const version = obj(group, 'version')
          const folder = obj(group, 'parentFolder')
          return {
            id: toStringOrNull(group.id),
            name: toStringOrNull(group.name),
            fileUrn: toStringOrNull(identifiers?.fileUrn),
            fileVersionUrn: toStringOrNull(identifiers?.fileVersionUrn),
            versionNumber: num(version?.versionNumber),
            versionCreatedOn: toStringOrNull(version?.createdOn),
            lastModifiedOn: toStringOrNull(group.lastModifiedOn),
            parentFolderId: toStringOrNull(folder?.id),
            parentFolderName: toStringOrNull(folder?.name),
          }
        }),
        nextCursor,
        pageSize,
      },
    }
  },

  outputs: {
    elementGroups: {
      type: 'array',
      description: 'Element groups in this page',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Element group ID' },
          name: { type: 'string', description: 'Model file name', nullable: true },
          fileUrn: {
            type: 'string',
            description: 'Data Management item URN of the file',
            nullable: true,
          },
          fileVersionUrn: {
            type: 'string',
            description: 'Data Management version URN of the file',
            nullable: true,
          },
          versionNumber: { type: 'number', description: 'Current version number', nullable: true },
          versionCreatedOn: {
            type: 'string',
            description: 'When the current version was created',
            nullable: true,
          },
          lastModifiedOn: { type: 'string', description: 'Last modified time', nullable: true },
          parentFolderId: { type: 'string', description: 'Parent folder ID', nullable: true },
          parentFolderName: { type: 'string', description: 'Parent folder name', nullable: true },
        },
      },
    },
    ...PAGINATION_OUTPUTS,
  },
}
