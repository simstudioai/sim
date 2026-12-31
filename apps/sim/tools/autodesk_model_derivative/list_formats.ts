import {
  AUTODESK_ACCESS_TOKEN_PARAM,
  AUTODESK_CREDENTIAL_REGION_PARAM,
  AUTODESK_OAUTH,
  autodeskHeaders,
} from '@/tools/autodesk/shared'
import type {
  AutodeskModelDerivativeListFormatsParams,
  AutodeskModelDerivativeListFormatsResponse,
} from '@/tools/autodesk_model_derivative/types'
import { modelDerivativeUrl } from '@/tools/autodesk_model_derivative/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskModelDerivativeListFormatsTool: ToolConfig<
  AutodeskModelDerivativeListFormatsParams,
  AutodeskModelDerivativeListFormatsResponse
> = {
  id: 'autodesk_model_derivative_list_formats',
  name: 'Autodesk Model Derivative List Formats',
  description:
    'List the output formats Model Derivative can translate to, each with the source file extensions it accepts.',
  version: '1.0.0',
  effect: 'read',

  oauth: AUTODESK_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    credentialRegion: AUTODESK_CREDENTIAL_REGION_PARAM,
  },

  request: {
    url: () => modelDerivativeUrl('/formats'),
    method: 'GET',
    headers: (params) => autodeskHeaders({ accessToken: params.accessToken, regionHeader: false }),
  },

  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const data = await response.json()
    const formats: Record<string, string[]> = {}
    const source = data?.formats
    if (source && typeof source === 'object') {
      for (const [outputType, extensions] of Object.entries(source as Record<string, unknown>)) {
        formats[outputType] = Array.isArray(extensions)
          ? extensions.filter((extension): extension is string => typeof extension === 'string')
          : []
      }
    }
    return { success: true, output: { formats } }
  },

  outputs: {
    formats: {
      type: 'json',
      description:
        'Map of output format (svf, svf2, thumbnail, obj, stl, step, iges, ifc, dwg, fbx) to the lowercase source extensions it accepts; some entries are patterns such as "asm\\.\\d+$"',
    },
  },
}
