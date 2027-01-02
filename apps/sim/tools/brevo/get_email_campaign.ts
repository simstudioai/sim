import { toBooleanFromInput } from '@sim/utils/coerce'
import { BREVO_CAMPAIGN_PROPERTIES } from '@/tools/brevo/outputs'
import type { BrevoCampaignResponse, BrevoGetCampaignParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  BREVO_READ,
  brevoId,
  brevoUrl,
  pickBrevo,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const STATISTICS = new Set([
  'globalStats',
  'linksStats',
  'statsByDomain',
  'statsByDevice',
  'statsByBrowser',
])

/** https://developers.brevo.com/reference/get-email-campaign */
export const brevoGetEmailCampaignTool: ToolConfig<BrevoGetCampaignParams, BrevoCampaignResponse> =
  {
    id: 'brevo_get_email_campaign',
    name: 'Brevo Get Email Campaign',
    description:
      'Get an email campaign report: its settings, recipients, content and statistics (opens, clicks, bounces, unsubscriptions).',
    version: '1.0.0',
    effect: 'read',
    oauth: BREVO_OAUTH,
    errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
    params: {
      ...BREVO_AUTH_PARAMS,
      campaignId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Campaign ID',
      },
      statistics: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Only this statistic: globalStats, linksStats, statsByDomain, statsByDevice or statsByBrowser',
      },
      excludeHtmlContent: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'Return htmlContent as an empty string to keep the result small',
      },
    },
    request: {
      ...BREVO_READ,
      url: (params) => {
        const statistics = params.statistics?.trim()
        if (statistics && !STATISTICS.has(statistics)) {
          throw new Error(`statistics must be one of ${[...STATISTICS].join(', ')}`)
        }
        return brevoUrl(`/emailCampaigns/${brevoId(params.campaignId, 'campaignId')}`, {
          statistics: statistics || undefined,
          excludeHtmlContent: toBooleanFromInput(params.excludeHtmlContent),
        })
      },
    },
    transformResponse: async (response) => ({
      success: true,
      output: { campaign: pickBrevo(await response.json(), BREVO_CAMPAIGN_PROPERTIES) },
    }),
    outputs: {
      campaign: {
        type: 'json',
        description: 'The campaign',
        properties: BREVO_CAMPAIGN_PROPERTIES,
      },
    },
  }
