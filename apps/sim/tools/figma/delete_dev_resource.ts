import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  FigmaDeleteDevResourceParams,
  FigmaDeleteDevResourceResponse,
} from '@/tools/figma/types'
import { FIGMA_AUTH_PARAMS, FIGMA_OAUTH, FIGMA_WRITE, figmaUrl } from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaDeleteDevResourceTool: ToolConfig<
  FigmaDeleteDevResourceParams,
  FigmaDeleteDevResourceResponse
> = {
  id: 'figma_delete_dev_resource',
  name: 'Figma Delete Dev Resource',
  description: 'Remove a dev resource from a Figma file.',
  version: '1.0.0',
  effect: 'write',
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
    devResourceId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the dev resource, from List Dev Resources',
    },
  },
  request: {
    ...FIGMA_WRITE,
    url: (params) =>
      figmaUrl(
        `/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/dev_resources/${safeUrlPathSegment(params.devResourceId, 'devResourceId')}`
      ),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { devResourceId: String(params?.devResourceId ?? '').trim(), deleted: true },
  }),
  outputs: {
    devResourceId: { type: 'string', description: 'ID of the deleted dev resource' },
    deleted: { type: 'boolean', description: 'Whether the dev resource was deleted' },
  },
}
