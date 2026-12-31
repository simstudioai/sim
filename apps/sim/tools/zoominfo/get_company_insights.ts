import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { INSIGHT_OUTPUT } from '@/tools/zoominfo/outputs'
import { zoominfoAuthParams } from '@/tools/zoominfo/params'
import type {
  ZoomInfoGetCompanyInsightsParams,
  ZoomInfoGetCompanyInsightsResponse,
} from '@/tools/zoominfo/types'
import { extractDataArray, transformZoomInfoResponse } from '@/tools/zoominfo/utils'

export const zoominfoGetCompanyInsightsTool: InternalToolConfig<
  ZoomInfoGetCompanyInsightsParams,
  ZoomInfoGetCompanyInsightsResponse
> = {
  id: 'zoominfo_get_company_insights',
  name: 'ZoomInfo Get Company Insights',
  description:
    'Get sales insights for up to 50 companies, such as funding, leadership changes, and intent spikes.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
    companyIds: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'JSON array or comma-separated list of up to 50 ZoomInfo company IDs',
    },
    signalTypes: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON array or comma-separated list of insight types, e.g. ["zi.funding","zi.cxochange"]. Returns all types if omitted. Types: zi.funding, zi.cxochange, zi.scoop, zi.websights, zi.buyingcommitteechange, zi.account-level-intent.spike, zi.intent.competitor.spike, zi.mpocchange, zi.g2, zi.trustradius, zi.anomaloushiring, zi.formcomplete, zi.podcastmentions, zi.marketingcampaigns, zi.technology, zi.seniorjobpostings, zi.personwebsights, zi.personbasednews, zi.wondeal, zi.newcontactpreviouslyworkedforcustomer, zi.personchange, zi.upcomingmeeting, zi.lowactivecontacts, zi.nodecisionmaker, zi.nopostmeetingfollowup, zi.upcomingrenewal, zi.m&a, zi.productlaunch, zi.earnings, zi.partnership, zi.layoffs, zi.painpoint, zi.divestiture, zi.ipo, zi.award, zi.project',
    },
  },

  operation: {
    input: (params) => params,
  },

  transformResponse: async (response: Response) => {
    const { data } = await transformZoomInfoResponse(response)
    return { success: true, output: { insights: extractDataArray(data) } }
  },

  outputs: {
    insights: INSIGHT_OUTPUT,
  },
}
