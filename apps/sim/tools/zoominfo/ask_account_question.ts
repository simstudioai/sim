import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { zoominfoAuthParams } from '@/tools/zoominfo/params'
import type {
  ZoomInfoAskAccountQuestionParams,
  ZoomInfoAskAccountQuestionResponse,
} from '@/tools/zoominfo/types'
import { extractTextAttribute, transformZoomInfoResponse } from '@/tools/zoominfo/utils'

export const zoominfoAskAccountQuestionTool: InternalToolConfig<
  ZoomInfoAskAccountQuestionParams,
  ZoomInfoAskAccountQuestionResponse
> = {
  id: 'zoominfo_ask_account_question',
  name: 'ZoomInfo Ask Account Question',
  description:
    'Ask ZoomInfo’s AI a question about a target account. Needs ZoomInfo Copilot, and the company must be a target account.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
    companyId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ZoomInfo company ID',
    },
    question: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Question to ask about the account',
    },
  },

  operation: {
    input: (params) => params,
    modelInput: { mode: 'project', select: (params) => ({ question: params.question }) },
  },

  transformResponse: async (response: Response) => {
    const { data } = await transformZoomInfoResponse(response)
    return { success: true, output: { answer: extractTextAttribute(data, 'answer') } }
  },

  outputs: {
    answer: { type: 'string', description: 'Answer to the question' },
  },
}
