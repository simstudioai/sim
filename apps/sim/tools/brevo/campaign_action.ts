import type { BrevoCampaignIdResponse } from '@/tools/brevo/types'
import type { ToolConfig } from '@/tools/types'

export const CAMPAIGN_ID_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'Campaign ID',
} as const satisfies ToolConfig['params'][string]

/** The result of a campaign call that answers 204 with no body. */
export async function campaignIdResult(
  _response: Response,
  params?: { campaignId: string }
): Promise<BrevoCampaignIdResponse> {
  return { success: true, output: { campaignId: String(params?.campaignId ?? '').trim() } }
}

export const CAMPAIGN_ID_OUTPUTS = {
  campaignId: { type: 'string', description: 'Campaign ID' },
} as const satisfies ToolConfig['outputs']
