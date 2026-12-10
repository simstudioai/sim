import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskModelDerivativeModelViewsResponse,
  AutodeskModelDerivativeUrnParams,
} from '@/tools/autodesk_model_derivative/types'
import {
  AUTODESK_MD_AUTH_PARAMS,
  AUTODESK_MD_URN_PARAM,
  designPath,
  modelDerivativeHeaders,
} from '@/tools/autodesk_model_derivative/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskModelDerivativeListModelViewsTool: ToolConfig<
  AutodeskModelDerivativeUrnParams,
  AutodeskModelDerivativeModelViewsResponse
> = {
  id: 'autodesk_model_derivative_list_model_views',
  name: 'Autodesk Model Derivative List Model Views',
  description:
    'List the 2D and 3D model views of a translated design. Each view GUID is what the object tree and property tools take. Needs a finished SVF or SVF2 translation.',
  version: '1.0.0',
  effect: 'read',

  oauth: AUTODESK_OAUTH,

  params: {
    ...AUTODESK_MD_AUTH_PARAMS,
    urn: AUTODESK_MD_URN_PARAM,
  },

  request: {
    url: (params) => designPath(params.urn, '/metadata'),
    method: 'GET',
    headers: (params) => modelDerivativeHeaders(params),
  },

  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const data = await response.json()
    const views = toArray(toRecord(data?.data).metadata).map((entry) => {
      const view = toRecord(entry)
      return {
        name: toStringOrNull(view.name),
        guid: toStringOrNull(view.guid) ?? '',
        role: toStringOrNull(view.role),
        isMasterView: toBooleanOrNull(view.isMasterView),
      }
    })
    return { success: true, output: { views } }
  },

  outputs: {
    views: {
      type: 'array',
      description: 'Model views of the design',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'View name', nullable: true },
          guid: { type: 'string', description: 'View GUID (the Model GUID other tools take)' },
          role: { type: 'string', description: 'View type: 2d or 3d', nullable: true },
          isMasterView: {
            type: 'boolean',
            description: 'Whether this is a Revit master view',
            nullable: true,
          },
        },
      },
    },
  },
}
