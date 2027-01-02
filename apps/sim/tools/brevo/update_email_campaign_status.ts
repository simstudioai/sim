import {
  CAMPAIGN_ID_OUTPUTS,
  CAMPAIGN_ID_PARAM,
  campaignIdResult,
} from '@/tools/brevo/campaign_action'
import type { BrevoCampaignIdResponse, BrevoUpdateCampaignStatusParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoId,
  brevoJsonHeaders,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const STATUSES = new Set([
  'suspended',
  'archive',
  'darchive',
  'sent',
  'queued',
  'replicate',
  'replicateTemplate',
  'cancel',
  'draft',
])

/** https://developers.brevo.com/reference/update-campaign-status */
export const brevoUpdateEmailCampaignStatusTool: ToolConfig<
  BrevoUpdateCampaignStatusParams,
  BrevoCampaignIdResponse
> = {
  id: 'brevo_update_email_campaign_status',
  name: 'Brevo Update Email Campaign Status',
  description:
    'Change the status of an email campaign: suspend, cancel, archive or unarchive it, return it to draft, or replicate it.',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    campaignId: CAMPAIGN_ID_PARAM,
    status: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'New status: suspended, cancel, archive, darchive (unarchive), draft, queued, sent, replicate, or replicateTemplate (template campaigns only)',
    },
  },
  request: {
    url: (params) => brevoUrl(`/emailCampaigns/${brevoId(params.campaignId, 'campaignId')}/status`),
    method: 'PUT',
    headers: brevoJsonHeaders,
    body: (params) => {
      const status = String(params.status ?? '').trim()
      if (!STATUSES.has(status))
        throw new Error(`status must be one of ${[...STATUSES].join(', ')}`)
      return { status }
    },
  },
  transformResponse: campaignIdResult,
  outputs: CAMPAIGN_ID_OUTPUTS,
}
