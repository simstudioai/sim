import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR } from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpTriggerJourneyStepParams {
  apiKey: string
  journeyId: string
  stepId: string
  emailAddress: string
}

export interface MailchimpTriggerJourneyStepResponse {
  success: boolean
  output: {
    success: boolean
  }
}

export const mailchimpTriggerJourneyStepTool: ToolConfig<
  MailchimpTriggerJourneyStepParams,
  MailchimpTriggerJourneyStepResponse
> = {
  id: 'mailchimp_trigger_journey_step',
  name: 'Trigger Mailchimp Customer Journey Step',
  description:
    'Trigger the API step of a Mailchimp automation flow (Customer Journey) for a contact',
  version: '1.0.0',
  effect: 'write',
  oauth: MAILCHIMP_CREDENTIAL_OAUTH,
  errorExtractor: MAILCHIMP_ERROR_EXTRACTOR,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Mailchimp API key with server prefix',
    },
    journeyId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Journey ID from the URL Mailchimp shows when you add the API trigger step',
    },
    stepId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Step ID from the URL Mailchimp shows when you add the API trigger step',
    },
    emailAddress: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Email address of the audience member to trigger the step for',
    },
  },

  request: {
    url: (params) =>
      buildMailchimpUrl(
        params.apiKey,
        `/customer-journeys/journeys/${safeUrlPathSegment(params.journeyId, 'journeyId')}/steps/${safeUrlPathSegment(params.stepId, 'stepId')}/actions/trigger`
      ),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => ({ email_address: params.emailAddress }),
  },

  transformResponse: async () => ({ success: true, output: { success: true } }),

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Trigger confirmation',
      properties: {
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
