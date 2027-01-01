import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FigmaFileKeyParams, FigmaGetImageFillsResponse } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_FILE_KEY_PARAM,
  FIGMA_OAUTH,
  FIGMA_READ,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaGetImageFillsTool: ToolConfig<FigmaFileKeyParams, FigmaGetImageFillsResponse> = {
  id: 'figma_get_image_fills',
  name: 'Figma Get Image Fills',
  description:
    'Get download URLs for every image placed in a Figma file (its image fills), keyed by the imageRef that nodes use. The URLs expire within 14 days.',
  version: '1.0.0',
  effect: 'read',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: {
    ...FIGMA_AUTH_PARAMS,
    ...FIGMA_FILE_KEY_PARAM,
  },
  request: {
    ...FIGMA_READ,
    url: (params) => figmaUrl(`/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/images`),
  },
  transformResponse: async (response) => {
    const images = toRecord(toRecord(toRecord(await response.json()).meta).images)
    return {
      success: true,
      output: {
        images: Object.entries(images).map(([imageRef, url]) => ({
          imageRef,
          url: toStringOrNull(url),
        })),
      },
    }
  },
  outputs: {
    images: {
      type: 'array',
      description: 'Image fills in the file',
      items: {
        type: 'object',
        properties: {
          imageRef: {
            type: 'string',
            description: 'Image reference, matching imageRef in a node paint',
          },
          url: { type: 'string', description: 'Download URL of the image', nullable: true },
        },
      },
    },
  },
}
