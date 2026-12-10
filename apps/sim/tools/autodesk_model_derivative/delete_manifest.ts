import { toStringOrNull } from '@sim/utils/coerce'
import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskModelDerivativeDeleteManifestResponse,
  AutodeskModelDerivativeUrnParams,
} from '@/tools/autodesk_model_derivative/types'
import { toModelDerivativeUrn } from '@/tools/autodesk_model_derivative/urn'
import {
  AUTODESK_MD_AUTH_PARAMS,
  AUTODESK_MD_URN_PARAM,
  designPath,
  modelDerivativeHeaders,
  readOptionalJson,
} from '@/tools/autodesk_model_derivative/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskModelDerivativeDeleteManifestTool: ToolConfig<
  AutodeskModelDerivativeUrnParams,
  AutodeskModelDerivativeDeleteManifestResponse
> = {
  id: 'autodesk_model_derivative_delete_manifest',
  name: 'Autodesk Model Derivative Delete Manifest',
  description:
    'Delete the manifest and every derivative (viewables, exports, thumbnails, property data) of a design. The source file is kept.',
  version: '1.0.0',
  effect: 'write',

  oauth: AUTODESK_OAUTH,

  params: {
    ...AUTODESK_MD_AUTH_PARAMS,
    urn: AUTODESK_MD_URN_PARAM,
  },

  request: {
    url: (params) => designPath(params.urn, '/manifest'),
    method: 'DELETE',
    headers: (params) => modelDerivativeHeaders(params),
  },

  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response, params) => {
    const data = await readOptionalJson(response)
    return {
      success: true,
      output: {
        result: toStringOrNull(data.result),
        urn: params ? toModelDerivativeUrn(params.urn) : '',
      },
    }
  },

  outputs: {
    result: {
      type: 'string',
      description: 'Result reported by Autodesk ("success")',
      nullable: true,
    },
    urn: { type: 'string', description: 'URN of the design whose derivatives were deleted' },
  },
}
