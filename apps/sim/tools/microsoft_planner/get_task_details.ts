import { createLogger } from '@sim/logger'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  MicrosoftPlannerGetTaskDetailsResponse,
  MicrosoftPlannerToolParams,
} from '@/tools/microsoft_planner/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const logger = createLogger('MicrosoftPlannerGetTaskDetails')

export const getTaskDetailsTool: ToolConfig<
  MicrosoftPlannerToolParams,
  MicrosoftPlannerGetTaskDetailsResponse
> = {
  id: 'microsoft_planner_get_task_details',
  name: 'Get Microsoft Planner Task Details',
  description: 'Get detailed information about a task including checklist and references',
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
    taskId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the task (e.g., "pbT5K2OVkkO1M7r5bfsJ6JgAGD5m")',
    },
  },

  request: {
    url: (params) => {
      const taskId = params.taskId?.trim()
      if (!taskId) {
        throw new Error('Task ID is required')
      }
      return microsoftGraphUrl(
        `/v1.0/planner/tasks/${safeUrlPathSegment(taskId, 'taskId')}/details`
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

  transformResponse: async (response: Response) => {
    const taskDetails = await response.json()
    logger.info('Task details retrieved:', taskDetails)

    const etag = taskDetails['@odata.etag'] || ''

    const result: MicrosoftPlannerGetTaskDetailsResponse = {
      success: true,
      output: {
        taskDetails,
        etag,
        metadata: {
          taskId: taskDetails.id,
        },
      },
    }

    return result
  },

  outputs: {
    success: {
      type: 'boolean',
      description: 'Whether the task details were retrieved successfully',
    },
    taskDetails: {
      type: 'object',
      description: 'The task details including description, checklist, and references',
    },
    etag: {
      type: 'string',
      description: 'The ETag value for this task details - use this for update operations',
    },
    metadata: {
      type: 'object',
      description: 'Metadata including taskId',
      properties: {
        taskId: { type: 'string', description: 'Task ID' },
      },
    },
  },
}
