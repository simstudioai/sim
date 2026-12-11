import { filterUndefined, toRecord } from '@sim/utils/object'
import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsSearchFolderParams,
  AutodeskDocsSearchFolderResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  buildFilterQuery,
  dataManagementHeaders,
  dataManagementUrl,
  filtersParam,
  ITEM_OUTPUT_PROPERTIES,
  includedOf,
  MAX_SEARCH_PAGE_NUMBER,
  mapItem,
  mapVersion,
  PAGE_OUTPUTS,
  PROJECT_ID_PARAM,
  pageOutput,
  projectPath,
  resourcesOf,
  searchPageNumber,
  urnSegment,
  VERSION_OUTPUT_PROPERTIES,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

function fileTypes(value: string | undefined): string | undefined {
  const types = (value ?? '')
    .split(',')
    .map((type) => type.trim().replace(/^\./, ''))
    .filter(Boolean)
  return types.length > 0 ? types.join(',') : undefined
}

export const autodeskDocsSearchFolderTool: ToolConfig<
  AutodeskDocsSearchFolderParams,
  AutodeskDocsSearchFolderResponse
> = {
  id: 'autodesk_docs_search_folder',
  name: 'Autodesk Docs Search Folder',
  description:
    'Search a folder and all its subfolders for files, returning the latest version of each match. Filter by file type, name, or any version attribute.',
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
      description:
        'Folder ID to search in, including subfolders (e.g., "urn:adsk.wipprod:fs.folder:co.abc123")',
    },
    fileType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'File extensions to match, comma-separated (e.g., "rvt,dwg,pdf")',
    },
    nameContains: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Text the file name must contain (case-sensitive)',
    },
    filters: filtersParam('{"lastModifiedTime-ge": "2026-01-01", "fileType": ["dwg", "pdf"]}'),
    pageNumber: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page to return, 0 to 49. For more results, search a subfolder.',
    },
  },
  request: {
    url: (params) =>
      dataManagementUrl(
        `${projectPath(params.projectId)}/folders/${urnSegment(params.folderId, 'folderId')}/search`,
        {
          ...buildFilterQuery(params.filters),
          ...filterUndefined({
            'filter[fileType]': fileTypes(params.fileType),
            'filter[attributes.name]-contains': params.nameContains?.trim() || undefined,
            'page[number]': searchPageNumber(params.pageNumber),
          }),
        }
      ),
    method: 'GET',
    headers: (params) => dataManagementHeaders(params),
  },
  transformResponse: async (response, params) => {
    const body: unknown = await response.json()
    const versions = resourcesOf(body)
    const page = pageOutput(body, params?.pageNumber)
    const approximate = toRecord(toRecord(body).meta).approximateNumberOfPages
    const lastPage = page.nextPageNumber !== null && page.nextPageNumber > MAX_SEARCH_PAGE_NUMBER
    return {
      success: true,
      output: {
        versions: versions.map(mapVersion),
        items: includedOf(body)
          .filter((entry) => entry.type === 'items')
          .map((entry) => mapItem(entry, versions)),
        approximateNumberOfPages: typeof approximate === 'number' ? approximate : null,
        hasMore: page.hasMore && !lastPage,
        nextPageNumber: lastPage ? null : page.nextPageNumber,
      },
    }
  },
  outputs: {
    versions: {
      type: 'array',
      description: 'Latest version of each matching file',
      items: { type: 'object', properties: VERSION_OUTPUT_PROPERTIES },
    },
    items: {
      type: 'array',
      description: 'The files (items) the matching versions belong to',
      items: { type: 'object', properties: ITEM_OUTPUT_PROPERTIES },
    },
    approximateNumberOfPages: {
      type: 'number',
      description: 'Approximate number of result pages',
      nullable: true,
    },
    ...PAGE_OUTPUTS,
  },
}
