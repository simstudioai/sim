import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskModelDerivativeFileResponse,
  AutodeskModelDerivativeThumbnailParams,
} from '@/tools/autodesk_model_derivative/types'
import {
  AUTODESK_MD_AUTH_PARAMS,
  AUTODESK_MD_URN_PARAM,
  designPath,
  modelDerivativeHeaders,
} from '@/tools/autodesk_model_derivative/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolFileData } from '@/tools/types'

const THUMBNAIL_SIZES = [100, 200, 400]

function thumbnailFileName(header: string | null): string {
  if (!header) return 'thumbnail.png'
  let name = header
  try {
    name = decodeURIComponent(header)
  } catch {}
  const base = name.trim().replace(/[/\\]/g, '_') || 'thumbnail'
  return base.toLowerCase().endsWith('.png') ? base : `${base}.png`
}

export const autodeskModelDerivativeGetThumbnailTool: ToolConfig<
  AutodeskModelDerivativeThumbnailParams,
  AutodeskModelDerivativeFileResponse & { output: { file: ToolFileData } }
> = {
  id: 'autodesk_model_derivative_get_thumbnail',
  name: 'Autodesk Model Derivative Get Thumbnail',
  description: 'Download the PNG thumbnail of a translated design as a file.',
  version: '1.0.0',
  effect: 'read',

  oauth: AUTODESK_OAUTH,

  params: {
    ...AUTODESK_MD_AUTH_PARAMS,
    urn: AUTODESK_MD_URN_PARAM,
    width: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Thumbnail size in pixels: 100, 200, or 400 (default: the one closest to 200)',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(designPath(params.urn, '/thumbnail'))
      if (params.width !== undefined && params.width !== null && params.width !== '') {
        const width = Number(params.width)
        if (!THUMBNAIL_SIZES.includes(width)) {
          throw new Error('Thumbnail size must be 100, 200, or 400')
        }
        url.searchParams.set('width', String(width))
        url.searchParams.set('height', String(width))
      }
      return url.toString()
    },
    method: 'GET',
    headers: (params) => ({ ...modelDerivativeHeaders(params), Accept: 'image/png' }),
    responseType: 'binary',
  },

  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const buffer = Buffer.from(await response.arrayBuffer())
    return {
      success: true,
      output: {
        file: {
          name: thumbnailFileName(response.headers.get('x-ads-name')),
          mimeType: response.headers.get('content-type') || 'image/png',
          data: buffer,
          size: buffer.length,
        },
      },
    }
  },

  outputs: {
    file: { type: 'file', description: 'PNG thumbnail stored in execution files' },
  },
}
