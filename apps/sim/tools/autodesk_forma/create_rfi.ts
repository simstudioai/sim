import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import { RFI_OUTPUT } from '@/tools/autodesk_forma/outputs'
import { FORMA_PROJECT_PARAMS, FORMA_RFI_FIELD_PARAMS } from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaCreateRfiParams,
  AutodeskFormaRfiResponse,
} from '@/tools/autodesk_forma/types'
import { buildRfiBody, formaProjectUrl, mapRfi, userApiHeaders } from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaCreateRfiTool: ToolConfig<
  AutodeskFormaCreateRfiParams,
  AutodeskFormaRfiResponse
> = {
  id: 'autodesk_forma_create_rfi',
  name: 'Autodesk Forma Create RFI',
  description:
    'Create an RFI in an Autodesk Construction Cloud project. Which statuses you can create in, and which fields each needs, depends on the project workflow and your role. Not available for BIM 360 projects.',
  version: '1.0.0',
  effect: 'write',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    ...FORMA_PROJECT_PARAMS,
    title: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'RFI title',
    },
    status: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Starting status allowed by the project workflow, typically draft (only you as assignee), submitted, or open (both need an assignee). Other documented values: answered, rejected, closed, void (US workflow); openRev1, openRev2, answeredRev1, answeredManager (EU workflow)',
    },
    ...FORMA_RFI_FIELD_PARAMS,
  },

  request: {
    url: (params) => formaProjectUrl('/construction/rfis/v3', params.projectId, '/rfis'),
    method: 'POST',
    headers: (params) => userApiHeaders(params, 'application/json'),
    body: (params) => {
      const body = buildRfiBody(params)
      if (!body.title) throw new Error('Title is required to create an RFI')
      if (!body.status) throw new Error('Status is required to create an RFI')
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
