import { filterUndefined } from '@sim/utils/object'
import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsListFolderContentsParams,
  AutodeskDocsListFolderContentsResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  buildFilterQuery,
  dataManagementHeaders,
  dataManagementUrl,
  FOLDER_OUTPUT_PROPERTIES,
  filtersParam,
  ITEM_OUTPUT_PROPERTIES,
  includedOf,
  mapFolder,
  mapItem,
  PAGE_LIMIT_PARAM,
  PAGE_NUMBER_PARAM,
  PAGE_OUTPUTS,
  PROJECT_ID_PARAM,
  pageOutput,
  pageQuery,
  projectPath,
  resourcesOf,
  urnSegment,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

function contentTypeFilter(value: string | undefined): string | undefined {
  const type = value?.trim()
  if (!type || type === 'all') return undefined
  if (type === 'folders' || type === 'items') return type
  throw new Error('Content type must be all, folders, or items')
}

export const autodeskDocsListFolderContentsTool: ToolConfig<
  AutodeskDocsListFolderContentsParams,
  AutodeskDocsListFolderContentsResponse
> = {
  id: 'autodesk_docs_list_folder_contents',
  name: 'Autodesk Docs List Folder Contents',
  description:
    'List the subfolders and files directly inside a folder (not recursive), with each file latest version. Filter by type, extension type, or any attribute.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: {
    ...AUTODESK_DOCS_BASE_PARAMS,
    projectId: PROJECT_ID_PARAM,
    folderId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Folder ID to list (e.g., "urn:adsk.wipprod:fs.folder:co.abc123")',
    },
    contentType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Return only folders or only items (files): all (default), folders, or items',
    },
    extensionType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Return only this extension type, e.g. items:autodesk.bim360:File or folders:autodesk.bim360:Folder; comma-separate several',
    },
    filters: filtersParam('{"lastModifiedTime-ge": "2026-01-01"}'),
    includeHidden: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Also return deleted (hidden) folders and files',
    },
    pageNumber: PAGE_NUMBER_PARAM,
    pageLimit: PAGE_LIMIT_PARAM,
  },
  request: {
    url: (params) =>
      dataManagementUrl(
        `${projectPath(params.projectId)}/folders/${urnSegment(params.folderId, 'folderId')}/contents`,
        {
          ...buildFilterQuery(params.filters),
          ...filterUndefined({
            'filter[type]': contentTypeFilter(params.contentType),
            'filter[extension.type]': params.extensionType?.trim() || undefined,
            includeHidden: params.includeHidden ? true : undefined,
            ...pageQuery(params),
          }),
        }
      ),
    method: 'GET',
    headers: (params) => dataManagementHeaders(params),
  },
  transformResponse: async (response, params) => {
    const body: unknown = await response.json()
    const resources = resourcesOf(body)
    const included = includedOf(body)
    return {
      success: true,
      output: {
        folders: resources.filter((entry) => entry.type === 'folders').map(mapFolder),
        items: resources
          .filter((entry) => entry.type === 'items')
          .map((entry) => mapItem(entry, included)),
        ...pageOutput(body, params?.pageNumber),
      },
    }
  },
  outputs: {
    folders: {
      type: 'array',
      description: 'Subfolders on this page',
      items: { type: 'object', properties: FOLDER_OUTPUT_PROPERTIES },
    },
    items: {
      type: 'array',
      description: 'Files (items) on this page, each with its latest version',
      items: { type: 'object', properties: ITEM_OUTPUT_PROPERTIES },
    },
    ...PAGE_OUTPUTS,
  },
}
