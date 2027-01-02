import type { LxmoneGetVideoTaskParams, LxmoneVideoTaskResponse } from '@/tools/lxmone/types'
import { LXMONE_VIDEO_TASK_OUTPUTS } from '@/tools/lxmone/types'
import {
  extractLxmoneErrorMessage,
  LXMONE_BASE_URL,
  lxmoneApiKeyParam,
  lxmoneHeaders,
  mapLxmoneVideoTask,
} from '@/tools/lxmone/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const lxmoneGetVideoTaskTool: ToolConfig<LxmoneGetVideoTaskParams, LxmoneVideoTaskResponse> =
  {
    id: 'lxmone_get_video_task',
    name: 'lxmone.xyz Get Video Task',
    description:
      'Check the status, progress, and output URL of an asynchronous lxmone.xyz video generation task.',
    version: '1.0.0',
    effect: 'read',
    params: {
      ...lxmoneApiKeyParam,
      taskId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Video task ID returned by lxmone_generate_video',
      },
    },
    request: {
      url: (params) =>
        `${LXMONE_BASE_URL}/v1/videos/${safeUrlPathSegment(params.taskId.trim(), 'taskId')}`,
      method: 'GET',
      headers: (params) => lxmoneHeaders(params.apiKey),
    },
    transformResponse: async (response, params) => {
      const payload = await response.json().catch(() => null)
      const fallbackTaskId = params?.taskId?.trim() || ''

      if (!response.ok) {
        const error = extractLxmoneErrorMessage(
          payload,
          `lxmone.xyz video status check failed with status ${response.status}`
        )
        return {
          success: false,
          output: {
            taskId: fallbackTaskId,
            status: 'error',
            model: null,
            progress: null,
            videoUrl: null,
            contentUrl: fallbackTaskId
              ? `${LXMONE_BASE_URL}/v1/videos/${encodeURIComponent(fallbackTaskId)}/content`
              : '',
            error,
          },
          error,
        }
      }

      return {
        success: true,
        output: mapLxmoneVideoTask(payload, fallbackTaskId),
      }
    },
    outputs: LXMONE_VIDEO_TASK_OUTPUTS,
  }
