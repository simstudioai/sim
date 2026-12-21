import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import { SUBMITTAL_ITEM_OUTPUT } from '@/tools/autodesk_forma/outputs'
import { FORMA_PROJECT_PARAMS } from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaGetSubmittalItemParams,
  AutodeskFormaGetSubmittalItemResponse,
} from '@/tools/autodesk_forma/types'
import {
  formaPathId,
  formaProjectUrl,
  mapSubmittalItem,
  userApiHeaders,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaGetSubmittalItemTool: ToolConfig<
  AutodeskFormaGetSubmittalItemParams,
  AutodeskFormaGetSubmittalItemResponse
> = {
  id: 'autodesk_forma_get_submittal_item',
  name: 'Autodesk Forma Get Submittal Item',
  description:
    'Get one submittal item in an Autodesk Construction Cloud project. Not available for BIM 360 projects.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    ...FORMA_PROJECT_PARAMS,
    itemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Submittal item ID (UUID)',
    },
  },

  request: {
    url: (params) =>
      formaProjectUrl(
        '/construction/submittals/v2',
        params.projectId,
        `/items/${formaPathId(params.itemId, 'Item ID')}`
      ),
    method: 'GET',
    headers: (params) => userApiHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    return { success: true, output: { submittalItem: mapSubmittalItem(data) } }
  },

  outputs: {
    submittalItem: SUBMITTAL_ITEM_OUTPUT,
  },
}
