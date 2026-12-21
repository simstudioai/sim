import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { zoominfoAuthParams } from '@/tools/zoominfo/params'
import type {
  ZoomInfoGetAccountSummaryParams,
  ZoomInfoGetAccountSummaryResponse,
} from '@/tools/zoominfo/types'
import { extractTextAttribute, transformZoomInfoResponse } from '@/tools/zoominfo/utils'

export const zoominfoGetAccountSummaryTool: InternalToolConfig<
  ZoomInfoGetAccountSummaryParams,
  ZoomInfoGetAccountSummaryResponse
> = {
  id: 'zoominfo_get_account_summary',
  name: 'ZoomInfo Get Account Summary',
  description:
    'Get ZoomInfo’s AI summary of a target account. Needs ZoomInfo Copilot, and the company must be a target account.',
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
  },

  operation: {
    input: (params) => params,
  },

  transformResponse: async (response: Response) => {
    const { data } = await transformZoomInfoResponse(response)
    return { success: true, output: { summary: extractTextAttribute(data, 'markdown') } }
  },

  outputs: {
    summary: { type: 'string', description: 'Account summary in Markdown' },
  },
}
