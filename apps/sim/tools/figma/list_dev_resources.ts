import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { FIGMA_DEV_RESOURCE_PROPERTIES, mapFigmaDevResource } from '@/tools/figma/outputs'
import type {
  FigmaListDevResourcesParams,
  FigmaListDevResourcesResponse,
} from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_OAUTH,
  FIGMA_READ,
  figmaNodeIds,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaListDevResourcesTool: ToolConfig<
  FigmaListDevResourcesParams,
  FigmaListDevResourcesResponse
> = {
  id: 'figma_list_dev_resources',
  name: 'Figma List Dev Resources',
  description:
    'List the dev resources (links to code, docs or tickets shown in Dev Mode) in a Figma file, optionally only those on some nodes.',
  version: '1.0.0',
  effect: 'read',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: {
    ...FIGMA_AUTH_PARAMS,
    fileKey: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Key of the file, the part after /file/ or /design/ in its URL. Must be a main file, not a branch',
    },
    nodeIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated node IDs, such as 1:2,1:3. Defaults to every node in the file',
    },
  },
  request: {
    ...FIGMA_READ,
    url: (params) =>
      figmaUrl(`/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/dev_resources`, {
        node_ids: figmaNodeIds(params.nodeIds),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { devResources: toArray(data.dev_resources).map(mapFigmaDevResource) },
    }
  },
  outputs: {
    devResources: {
      type: 'array',
      description: 'Dev resources in the file',
      items: { type: 'object', properties: FIGMA_DEV_RESOURCE_PROPERTIES },
    },
  },
}
