import { createLogger } from '@sim/logger'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  MicrosoftPlannerListPlansResponse,
  MicrosoftPlannerToolParams,
  PlannerPlan,
} from '@/tools/microsoft_planner/types'
import { collectPlannerPages, readPlannerJson } from '@/tools/microsoft_planner/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const logger = createLogger('MicrosoftPlannerListPlans')

export const listPlansTool: ToolConfig<
  MicrosoftPlannerToolParams,
  MicrosoftPlannerListPlansResponse
> = {
  id: 'microsoft_planner_list_plans',
  name: 'List Microsoft Planner Plans',
  description:
    'List all plans shared with the current user, or the plans owned by a Microsoft 365 group the current user is a member of',
  version: '1.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.MICROSOFT_GRAPH_ERRORS,

  oauth: {
    required: true,
    provider: 'microsoft-planner',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the Microsoft Planner API',
    },
    groupId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'ID of a Microsoft 365 group to list the plans of (e.g., "ebf3b108-5234-4e22-b93d-656d7dae5874"). Omit to list plans shared with the current user.',
    },
  },

  request: {
    url: (params) => {
      const groupId = params.groupId?.trim()
      if (groupId) {
        return microsoftGraphUrl(
          `/v1.0/groups/${safeUrlPathSegment(groupId, 'groupId')}/planner/plans`
        )
      }
      return microsoftGraphUrl('/v1.0/me/planner/plans')
    },
    method: 'GET',
    headers: (params) => {
      if (!params.accessToken) {
        throw new Error('Access token is required')
      }

      return {
        Authorization: `Bearer ${params.accessToken}`,
      }
    },
  },

  transformResponse: async (response, params, context) => {
    const firstPage = await readPlannerJson(response, context?.signal)
    const { items, hasMore } = await collectPlannerPages(
      firstPage,
      params?.accessToken,
      context?.signal
    )
    const plans = items as PlannerPlan[]
    const groupId = params?.groupId?.trim()
    logger.info('Listed plans', { count: plans.length, hasMore, byGroup: Boolean(groupId) })

    const result: MicrosoftPlannerListPlansResponse = {
      success: true,
      output: {
        plans,
        metadata: {
          count: plans.length,
          ...(groupId ? { groupId } : { userId: 'me' }),
          hasMore,
        },
      },
    }

    return result
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether plans were retrieved successfully' },
    plans: {
      type: 'array',
      description: 'Array of plan objects shared with the current user or owned by the group',
    },
    metadata: {
      type: 'object',
      description: 'Metadata including count, userId or groupId, and hasMore',
      properties: {
        count: { type: 'number', description: 'Number of plans returned' },
        userId: {
          type: 'string',
          description: 'User ID ("me") when listing the current user\'s plans',
          optional: true,
        },
        groupId: {
          type: 'string',
          description: "Group ID when listing a group's plans",
          optional: true,
        },
        hasMore: {
          type: 'boolean',
          description: 'True when more plans exist beyond the page limit and were not returned',
        },
      },
    },
  },
}
