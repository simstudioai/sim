import { isRecordLike } from '@sim/utils/object'
import { ashbyAuthHeaders, ashbyErrorMessage } from '@/tools/ashby/utils'
import { ASHBY_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig, ToolResponse } from '@/tools/types'

interface AshbyGetInterviewBriefingParams {
  apiKey: string
  interviewEventId: string
}

interface AshbyGetInterviewBriefingResponse extends ToolResponse {
  output: {
    applicationId: string
    interviewers: {
      userId: string
      isFeedbackRequired: boolean
      hasSubmittedFeedback: boolean
    }[]
  }
}

export const getInterviewBriefingTool: ToolConfig<
  AshbyGetInterviewBriefingParams,
  AshbyGetInterviewBriefingResponse
> = {
  id: 'ashby_get_interview_briefing',
  name: 'Ashby Get Interview Briefing',
  description: 'Read the feedback requirements and submission status of each interviewer.',
  version: '1.0.0',
  effect: 'read',
  oauth: ASHBY_CREDENTIAL_OAUTH,
  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Ashby API key with interview read access',
    },
    interviewEventId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Interview event UUID from the interview schedule',
    },
  },
  request: {
    url: 'https://api.ashbyhq.com/interviewBriefing.info',
    method: 'POST',
    headers: ({ apiKey }) => ashbyAuthHeaders(apiKey),
    body: ({ interviewEventId }) => ({ interviewEventId: interviewEventId.trim() }),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    if (!response.ok || !isRecordLike(data) || data.success !== true) {
      throw new Error(ashbyErrorMessage(data, 'Failed to get interview briefing'))
    }
    const { results } = data
    if (
      !isRecordLike(results) ||
      typeof results.applicationId !== 'string' ||
      !Array.isArray(results.interviewers)
    ) {
      throw new Error('Ashby did not return interview feedback status')
    }
    const interviewers = results.interviewers.map((interviewer: unknown) => {
      if (
        !isRecordLike(interviewer) ||
        typeof interviewer.userId !== 'string' ||
        typeof interviewer.isFeedbackRequired !== 'boolean' ||
        typeof interviewer.hasSubmittedFeedback !== 'boolean'
      ) {
        throw new Error('Ashby returned an invalid interviewer feedback status')
      }
      return {
        userId: interviewer.userId,
        isFeedbackRequired: interviewer.isFeedbackRequired,
        hasSubmittedFeedback: interviewer.hasSubmittedFeedback,
      }
    })
    return { success: true, output: { applicationId: results.applicationId, interviewers } }
  },
  outputs: {
    applicationId: { type: 'string', description: 'Application UUID for the interview' },
    interviewers: {
      type: 'array',
      description: 'Per-interviewer scorecard requirements and completion',
      items: {
        type: 'object',
        properties: {
          userId: { type: 'string', description: 'Ashby user UUID' },
          isFeedbackRequired: {
            type: 'boolean',
            description: 'Whether this interviewer owes feedback',
          },
          hasSubmittedFeedback: {
            type: 'boolean',
            description: 'Whether this interviewer submitted a scorecard',
          },
        },
      },
    },
  },
}
