import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { FIGMA_DEV_RESOURCE_PROPERTIES, mapFigmaDevResource } from '@/tools/figma/outputs'
import type { FigmaCreateDevResourcesResponse, FigmaDevResourcesParams } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_OAUTH,
  FIGMA_WRITE,
  figmaDevResourcesToCreate,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'

export const figmaCreateDevResourcesTool: ToolConfig<
  FigmaDevResourcesParams,
  FigmaCreateDevResourcesResponse
> = {
  id: 'figma_create_dev_resources',
  name: 'Figma Create Dev Resources',
  description:
    'Attach dev resources (links to code, docs or tickets shown in Dev Mode) to nodes in one or more Figma files. A node holds at most 10, and links that fail are listed in errors.',
  version: '1.0.0',
  effect: 'write',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: {
    ...FIGMA_AUTH_PARAMS,
    devResources: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Dev resources to create, as a JSON array of {"name", "url", "fileKey", "nodeId"}, such as [{"name": "Button.tsx", "url": "https://github.com/acme/app/blob/main/Button.tsx", "fileKey": "abc123", "nodeId": "1:2"}]',
    },
  },
  request: {
    ...FIGMA_WRITE,
    url: () => figmaUrl('/v1/dev_resources'),
    method: 'POST',
    body: (params) => ({ dev_resources: figmaDevResourcesToCreate(params.devResources) }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        devResources: toArray(data.links_created).map(mapFigmaDevResource),
        errors: toArray(data.errors).map((entry) => {
          const error = toRecord(entry)
          return {
            fileKey: toStringOrNull(error.file_key),
            nodeId: toStringOrNull(error.node_id),
            error: toStringOrNull(error.error),
          }
        }),
      },
    }
  },
  outputs: {
    devResources: {
      type: 'array',
      description: 'Dev resources that were created',
      items: { type: 'object', properties: FIGMA_DEV_RESOURCE_PROPERTIES },
    },
    errors: {
      type: 'array',
      description: 'Dev resources that could not be created, and why',
      items: {
        type: 'object',
        properties: {
          fileKey: { type: 'string', description: 'File key of the failed entry', nullable: true },
          nodeId: { type: 'string', description: 'Node ID of the failed entry', nullable: true },
          error: { type: 'string', description: 'Why it failed' },
        },
      },
    },
  },
}
