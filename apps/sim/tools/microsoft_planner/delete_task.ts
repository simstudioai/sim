import { createLogger } from '@sim/logger'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  MicrosoftPlannerDeleteTaskResponse,
  MicrosoftPlannerToolParams,
} from '@/tools/microsoft_planner/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const logger = createLogger('MicrosoftPlannerDeleteTask')

export const deleteTaskTool: ToolConfig<
  MicrosoftPlannerToolParams,
  MicrosoftPlannerDeleteTaskResponse
> = {
  id: 'microsoft_planner_delete_task',
  name: 'Delete Microsoft Planner Task',
  description: 'Delete a task from Microsoft Planner',
  version: '1.0',
  effect: 'write',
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
      description: 'The ID of the task to delete (e.g., "pbT5K2OVkkO1M7r5bfsJ6JgAGD5m")',
    },
    etag: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'The ETag value from the task to delete (If-Match header)',
    },
  },

  request: {
    url: (params) => {
      const taskId = params.taskId?.trim()
      if (!taskId) {
        throw new Error('Task ID is required')
      }
      return microsoftGraphUrl(`/v1.0/planner/tasks/${safeUrlPathSegment(taskId, 'taskId')}`)
    },
    method: 'DELETE',
    headers: (params) => {
      if (!params.accessToken) {
        throw new Error('Access token is required')
      }
      if (!params.etag) {
        throw new Error('ETag is required for delete operations')
      }

      let cleanedEtag = params.etag.trim()

      while (cleanedEtag.startsWith('"') && cleanedEtag.endsWith('"')) {
        cleanedEtag = cleanedEtag.slice(1, -1)
        logger.info('Removed surrounding quotes:', cleanedEtag)
      }

      if (cleanedEtag.includes('\\"')) {
        cleanedEtag = cleanedEtag.replace(/\\"/g, '"')
        logger.info('Cleaned escaped quotes from etag')
      }

      return {
        Authorization: `Bearer ${params.accessToken}`,
        'If-Match': cleanedEtag,
      }
    },
  },

  transformResponse: async () => {
    logger.info('Task deleted successfully')

    const result: MicrosoftPlannerDeleteTaskResponse = {
      success: true,
      output: {
        deleted: true,
        metadata: {},
      },
    }

    return result
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the task was deleted successfully' },
    deleted: { type: 'boolean', description: 'Confirmation of deletion' },
    metadata: { type: 'object', description: 'Additional metadata' },
  },
}
