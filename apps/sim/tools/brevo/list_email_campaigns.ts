import { toBooleanFromInput, toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { BREVO_CAMPAIGN_PROPERTIES, BREVO_PAGE_COUNT_OUTPUT } from '@/tools/brevo/outputs'
import type { BrevoCampaignsPageResponse, BrevoListCampaignsParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  BREVO_READ,
  brevoDateRange,
  brevoPageParams,
  brevoPageQuery,
  brevoUrl,
  pickBrevo,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const STATUSES = new Set([
  'suspended',
  'archive',
  'sent',
  'queued',
  'draft',
  'inProcess',
  'inReview',
  'cancelling',
  'cancelled',
])
const LIST_STATISTICS = new Set(['globalStats', 'linksStats', 'statsByDomain'])

function oneOf(value: string | undefined, allowed: Set<string>, name: string) {
  const text = value?.trim()
  if (!text) return undefined
  if (!allowed.has(text)) throw new Error(`${name} must be one of ${[...allowed].join(', ')}`)
  return text
}

/** https://developers.brevo.com/reference/get-email-campaigns */
export const brevoListEmailCampaignsTool: ToolConfig<
  BrevoListCampaignsParams,
  BrevoCampaignsPageResponse
> = {
  id: 'brevo_list_email_campaigns',
  name: 'Brevo List Email Campaigns',
  description:
    'List email campaigns, newest first, one page at a time. Filter by type, status or send date, and ask for global, link or domain statistics.',
  version: '1.0.0',
  effect: 'read',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    type: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only campaigns of this type: classic or trigger',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only campaigns with this status: draft, sent, queued, suspended, archive, inProcess, inReview, cancelling or cancelled',
    },
    statistics: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Statistics to include: globalStats, linksStats or statsByDomain. Covers events from the last 6 months',
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only campaigns sent from this date-time, such as 2026-01-01T00:00:00.000Z; requires endDate, with status empty or sent',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only campaigns sent up to this date-time; requires startDate, at most 2 years after it',
    },
    excludeHtmlContent: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Return htmlContent as an empty string to keep results small',
    },
    ...brevoPageParams(50, 100),
  },
  request: {
    ...BREVO_READ,
    url: (params) => {
      const status = oneOf(params.status, STATUSES, 'status')
      const dates = brevoDateRange(params)
      if (dates.startDate && status && status !== 'sent') {
        throw new Error('Dates filter sent campaigns only; leave status empty or sent')
      }
      return brevoUrl('/emailCampaigns', {
        type: oneOf(params.type, new Set(['classic', 'trigger']), 'type'),
        status,
        statistics: oneOf(params.statistics, LIST_STATISTICS, 'statistics'),
        ...dates,
        excludeHtmlContent: toBooleanFromInput(params.excludeHtmlContent),
        ...brevoPageQuery(params, 100),
      })
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        campaigns: toArray(data.campaigns).map((campaign) =>
          pickBrevo(campaign, BREVO_CAMPAIGN_PROPERTIES)
        ),
        count: toNumberOrNull(data.count),
      },
    }
  },
  outputs: {
    campaigns: {
      type: 'array',
      description: 'Campaigns on this page',
      items: { type: 'object', properties: BREVO_CAMPAIGN_PROPERTIES },
    },
    count: BREVO_PAGE_COUNT_OUTPUT,
  },
}
