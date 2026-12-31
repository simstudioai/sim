import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import { RFI_OUTPUT } from '@/tools/autodesk_forma/outputs'
import { FORMA_PROJECT_PARAMS, FORMA_RFI_FIELD_PARAMS } from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaRfiResponse,
  AutodeskFormaUpdateRfiParams,
} from '@/tools/autodesk_forma/types'
import {
  buildRfiBody,
  formaPathId,
  formaProjectUrl,
  mapRfi,
  userApiHeaders,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaUpdateRfiTool: ToolConfig<
  AutodeskFormaUpdateRfiParams,
  AutodeskFormaRfiResponse
> = {
  id: 'autodesk_forma_update_rfi',
  name: 'Autodesk Forma Update RFI',
  description:
    'Update an RFI in an Autodesk Construction Cloud project, including moving it through its workflow. Only the fields you set change. Not available for BIM 360 projects.',
  version: '1.0.0',
  effect: 'write',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    ...FORMA_PROJECT_PARAMS,
    rfiId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the RFI to update',
    },
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New title',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'New status, as the project workflow allows. US workflow: draft, submitted, open, answered, rejected, closed, void (e.g., draft to open needs an assignee; answered to closed needs an official response). EU workflow: draft, submitted, openRev1, openRev2, answeredRev1, answeredManager, closed, void',
    },
    ...FORMA_RFI_FIELD_PARAMS,
    officialResponse: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Official response text, required when closing an answered RFI',
    },
    officialResponseStatus: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Official response status sent with the official response (the reference lists answered and rejected)',
    },
  },

  request: {
    url: (params) =>
      formaProjectUrl(
        '/construction/rfis/v3',
        params.projectId,
        `/rfis/${formaPathId(params.rfiId, 'RFI ID')}`
      ),
    method: 'PATCH',
    headers: (params) => userApiHeaders(params, 'application/json'),
    body: (params) => {
      const body = buildRfiBody(params)
      if (Object.keys(body).length === 0) throw new Error('Set at least one field to update')
      return body
    },
  },

  transformResponse: async (response) => {
    const data = await response.json()
    return { success: true, output: { rfi: mapRfi(data) } }
  },

  outputs: {
    rfi: RFI_OUTPUT,
  },
}
