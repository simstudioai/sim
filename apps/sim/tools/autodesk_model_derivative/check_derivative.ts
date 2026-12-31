import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskModelDerivativeCheckDerivativeParams,
  AutodeskModelDerivativeCheckDerivativeResponse,
} from '@/tools/autodesk_model_derivative/types'
import {
  AUTODESK_MD_AUTH_PARAMS,
  AUTODESK_MD_URN_PARAM,
  designPath,
  modelDerivativeHeaders,
} from '@/tools/autodesk_model_derivative/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const autodeskModelDerivativeCheckDerivativeTool: ToolConfig<
  AutodeskModelDerivativeCheckDerivativeParams,
  AutodeskModelDerivativeCheckDerivativeResponse
> = {
  id: 'autodesk_model_derivative_check_derivative',
  name: 'Autodesk Model Derivative Check Derivative',
  description:
    'Check whether a derivative file is ready and how large it is, without downloading it (e.g., to stay under the 100 MB Download Derivative limit).',
  version: '1.0.0',
  effect: 'read',

  oauth: AUTODESK_OAUTH,

  params: {
    ...AUTODESK_MD_AUTH_PARAMS,
    urn: AUTODESK_MD_URN_PARAM,
    derivativeUrn: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Derivative URN from the manifest resources (e.g., "urn:adsk.viewing:fs.file:<urn>/output/geometry/model.obj")',
    },
  },

  request: {
    url: (params) =>
      designPath(
        params.urn,
        `/manifest/${safeUrlPathSegment(params.derivativeUrn, 'derivativeUrn', { allowSeparators: true })}`
      ),
    method: 'HEAD',
    headers: (params) => modelDerivativeHeaders(params),
  },

  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const ready = response.status !== 202
    const header = ready ? response.headers.get('content-length') : null
    const length = header === null || header.trim() === '' ? Number.NaN : Number(header)
    return {
      success: true,
      output: {
        ready,
        size: Number.isInteger(length) && length >= 0 ? length : null,
      },
    }
  },

  outputs: {
    ready: {
      type: 'boolean',
      description: 'False while Autodesk is still processing the derivative (HTTP 202)',
    },
    size: {
      type: 'number',
      description: 'Size of the derivative in bytes, when ready',
      nullable: true,
    },
  },
}
