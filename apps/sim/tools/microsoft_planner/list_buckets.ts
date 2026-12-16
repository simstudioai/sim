import { createLogger } from '@sim/logger'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  MicrosoftPlannerListBucketsResponse,
  MicrosoftPlannerToolParams,
  PlannerBucket,
} from '@/tools/microsoft_planner/types'
import { collectPlannerPages, readPlannerJson } from '@/tools/microsoft_planner/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const logger = createLogger('MicrosoftPlannerListBuckets')

export const listBucketsTool: ToolConfig<
  MicrosoftPlannerToolParams,
  MicrosoftPlannerListBucketsResponse
> = {
  id: 'microsoft_planner_list_buckets',
  name: 'List Microsoft Planner Buckets',
  description: 'List all buckets in a Microsoft Planner plan',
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
    planId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the plan (e.g., "xqQg5FS2LkCe54tAMV_v2ZgADW2J")',
    },
  },

  request: {
    url: (params) => {
      const planId = params.planId?.trim()
      if (!planId) {
        throw new Error('Plan ID is required')
      }
      return microsoftGraphUrl(
        `/v1.0/planner/plans/${safeUrlPathSegment(planId, 'planId')}/buckets`
      )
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
    const buckets = items as PlannerBucket[]
    logger.info('Listed buckets', { count: buckets.length, hasMore })

    const result: MicrosoftPlannerListBucketsResponse = {
      success: true,
      output: {
        buckets,
        metadata: {
          planId: buckets.length > 0 ? buckets[0].planId : null,
          count: buckets.length,
          hasMore,
        },
      },
    }

    return result
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether buckets were retrieved successfully' },
    buckets: { type: 'array', description: 'Array of bucket objects' },
    metadata: {
      type: 'object',
      description: 'Metadata including planId, count, and hasMore',
      properties: {
        planId: { type: 'string', description: 'Plan ID', optional: true },
        count: { type: 'number', description: 'Number of buckets returned' },
        hasMore: {
          type: 'boolean',
          description: 'True when more buckets exist beyond the page limit and were not returned',
        },
      },
    },
  },
}
