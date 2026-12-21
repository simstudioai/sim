import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskModelDerivativeManifestResponse,
  AutodeskModelDerivativeUrnParams,
} from '@/tools/autodesk_model_derivative/types'
import {
  AUTODESK_MD_AUTH_PARAMS,
  AUTODESK_MD_URN_PARAM,
  designPath,
  MANIFEST_OUTPUT_PROPERTIES,
  mapManifest,
  modelDerivativeHeaders,
} from '@/tools/autodesk_model_derivative/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskModelDerivativeGetManifestTool: ToolConfig<
  AutodeskModelDerivativeUrnParams,
  AutodeskModelDerivativeManifestResponse
> = {
  id: 'autodesk_model_derivative_get_manifest',
  name: 'Autodesk Model Derivative Get Manifest',
  description:
    'Get the translation status and manifest of a design: overall progress, each output format, and every derivative resource with its URN for downloading.',
  version: '1.0.0',
  effect: 'read',

  oauth: AUTODESK_OAUTH,

  params: {
    ...AUTODESK_MD_AUTH_PARAMS,
    urn: AUTODESK_MD_URN_PARAM,
  },

  request: {
    url: (params) => designPath(params.urn, '/manifest'),
    method: 'GET',
    headers: (params) => modelDerivativeHeaders(params),
  },

  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const data = await response.json()
    return { success: true, output: mapManifest(data) }
  },

  outputs: MANIFEST_OUTPUT_PROPERTIES,
}
