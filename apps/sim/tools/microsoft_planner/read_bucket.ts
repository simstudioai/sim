import { createLogger } from '@sim/logger'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  MicrosoftPlannerReadBucketResponse,
  MicrosoftPlannerToolParams,
} from '@/tools/microsoft_planner/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const logger = createLogger('MicrosoftPlannerReadBucket')

export const readBucketTool: ToolConfig<
  MicrosoftPlannerToolParams,
  MicrosoftPlannerReadBucketResponse
> = {
  id: 'microsoft_planner_read_bucket',
  name: 'Read Microsoft Planner Bucket',
  description: 'Get details of a specific bucket',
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
    bucketId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the bucket to retrieve (e.g., "hsOf2dhOJkC6Fey9VjDg1JgAC9Rq")',
    },
  },

  request: {
    url: (params) => {
      const bucketId = params.bucketId?.trim()
      if (!bucketId) {
        throw new Error('Bucket ID is required')
      }
      return microsoftGraphUrl(`/v1.0/planner/buckets/${safeUrlPathSegment(bucketId, 'bucketId')}`)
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

  transformResponse: async (response: Response) => {
    const bucket = await response.json()
    logger.info('Read bucket response:', bucket)

    const result: MicrosoftPlannerReadBucketResponse = {
      success: true,
      output: {
        bucket,
        metadata: {
          bucketId: bucket.id,
          planId: bucket.planId,
        },
      },
    }

    return result
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the bucket was retrieved successfully' },
    bucket: { type: 'object', description: 'The bucket object with all properties' },
    metadata: {
      type: 'object',
      description: 'Metadata including bucketId and planId',
      properties: {
        bucketId: { type: 'string', description: 'Bucket ID' },
        planId: { type: 'string', description: 'Parent plan ID' },
      },
    },
  },
}
