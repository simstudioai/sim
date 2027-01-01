import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  FIGMA_PAGINATION_PROPERTIES,
  FIGMA_VERSION_PROPERTIES,
  mapFigmaPagination,
  mapFigmaVersion,
} from '@/tools/figma/outputs'
import type { FigmaGetFileVersionsParams, FigmaGetFileVersionsResponse } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_FILE_KEY_PARAM,
  FIGMA_OAUTH,
  FIGMA_READ,
  figmaInteger,
  figmaUrl,
  figmaVersionId,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaGetFileVersionsTool: ToolConfig<
  FigmaGetFileVersionsParams,
  FigmaGetFileVersionsResponse
> = {
  id: 'figma_get_file_versions',
  name: 'Figma Get File Versions',
  description: 'List the version history of a Figma file, newest first, one page at a time.',
  version: '1.0.0',
  effect: 'read',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: {
    ...FIGMA_AUTH_PARAMS,
    ...FIGMA_FILE_KEY_PARAM,
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Versions per page, up to 50 (default 30)',
    },
    before: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Version ID; returns versions older than it. Pass the last version ID of a page to get the next page',
    },
    after: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Version ID; returns versions newer than it',
    },
  },
  request: {
    ...FIGMA_READ,
    url: (params) =>
      figmaUrl(`/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/versions`, {
        page_size: figmaInteger(params.pageSize, 'pageSize', { min: 1, max: 50 }),
        before: figmaVersionId(params.before, 'before'),
        after: figmaVersionId(params.after, 'after'),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        versions: toArray(data.versions).map(mapFigmaVersion),
        ...mapFigmaPagination(data.pagination),
      },
    }
  },
  outputs: {
    versions: {
      type: 'array',
      description: 'Versions of the file',
      items: { type: 'object', properties: FIGMA_VERSION_PROPERTIES },
    },
    ...FIGMA_PAGINATION_PROPERTIES,
  },
}
