import { toRecord } from '@sim/utils/object'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import { RFI_OUTPUT, RFI_RESPONSE_PROPERTIES } from '@/tools/autodesk_forma/outputs'
import { FORMA_PROJECT_PARAMS } from '@/tools/autodesk_forma/params'
import type { AutodeskFormaRfiParams, AutodeskFormaRfiResponse } from '@/tools/autodesk_forma/types'
import {
  formaPathId,
  formaProjectUrl,
  mapRfi,
  mapRfiResponses,
  userApiHeaders,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaGetRfiTool: ToolConfig<AutodeskFormaRfiParams, AutodeskFormaRfiResponse> =
  {
    id: 'autodesk_forma_get_rfi',
    name: 'Autodesk Forma Get RFI',
    description:
      'Get one RFI in an Autodesk Construction Cloud project, including its responses. Not available for BIM 360 projects.',
    version: '1.0.0',
    effect: 'read',
    oauth: AUTODESK_USER_OAUTH,
    errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

    params: {
      accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
      ...FORMA_PROJECT_PARAMS,
      rfiId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'RFI ID (UUID)',
      },
    },

    request: {
      url: (params) =>
        formaProjectUrl(
          '/construction/rfis/v3',
          params.projectId,
          `/rfis/${formaPathId(params.rfiId, 'RFI ID')}`
        ),
      method: 'GET',
      headers: (params) => userApiHeaders(params),
    },

    transformResponse: async (response) => {
      const data = await response.json()
      const record = toRecord(data)
      return {
        success: true,
        output: {
          rfi: mapRfi(record),
          responses: mapRfiResponses(record.responses),
          draftResponses: mapRfiResponses(record.draftResponses),
        },
      }
    },

    outputs: {
      rfi: RFI_OUTPUT,
      responses: {
        type: 'array',
        description: 'Responses to the RFI',
        items: { type: 'object', properties: RFI_RESPONSE_PROPERTIES },
      },
      draftResponses: {
        type: 'array',
        description: 'Draft responses visible to the current user',
        items: { type: 'object', properties: RFI_RESPONSE_PROPERTIES },
      },
    },
  }
