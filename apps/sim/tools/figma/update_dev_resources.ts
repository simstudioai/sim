import { toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike, toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FigmaDevResourcesParams, FigmaUpdateDevResourcesResponse } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_OAUTH,
  FIGMA_WRITE,
  figmaDevResourcesToUpdate,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'

export const figmaUpdateDevResourcesTool: ToolConfig<
  FigmaDevResourcesParams,
  FigmaUpdateDevResourcesResponse
> = {
  id: 'figma_update_dev_resources',
  name: 'Figma Update Dev Resources',
  description:
    'Rename dev resources or change their links, across one or more Figma files. Entries that fail are listed in errors.',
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
        'Dev resources to change, as a JSON array of {"id", "name"?, "url"?}, such as [{"id": "123", "url": "https://github.com/acme/app/pull/42"}]',
    },
  },
  request: {
    ...FIGMA_WRITE,
    url: () => figmaUrl('/v1/dev_resources'),
    method: 'PUT',
    body: (params) => ({ dev_resources: figmaDevResourcesToUpdate(params.devResources) }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        // The docs page gives links_updated as IDs and the OpenAPI spec as dev resources.
        updatedIds: toArray(data.links_updated)
          .map((entry) => (isRecordLike(entry) ? toStringOrNull(entry.id) : toStringOrNull(entry)))
          .filter((id): id is string => id !== null),
        errors: toArray(data.errors).map((entry) => {
          const error = toRecord(entry)
          return { id: toStringOrNull(error.id), error: toStringOrNull(error.error) }
        }),
      },
    }
  },
  outputs: {
    updatedIds: {
      type: 'array',
      description: 'IDs of the dev resources that were updated',
      items: { type: 'string' },
    },
    errors: {
      type: 'array',
      description: 'Dev resources that could not be updated, and why',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID of the failed entry', nullable: true },
          error: { type: 'string', description: 'Why it failed' },
        },
      },
    },
  },
}
