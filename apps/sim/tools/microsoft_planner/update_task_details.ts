import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  MicrosoftPlannerToolParams,
  MicrosoftPlannerUpdateTaskDetailsResponse,
  PlannerTaskDetails,
} from '@/tools/microsoft_planner/types'
import { parsePlannerIdList, parsePlannerTitleList } from '@/tools/microsoft_planner/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const logger = createLogger('MicrosoftPlannerUpdateTaskDetails')

const CHECKLIST_ITEM_TYPE = 'microsoft.graph.plannerChecklistItem'

function parseRawChecklist(value: unknown): Record<string, unknown> {
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Error('Checklist must be valid JSON')
    }
  }
  if (!isRecordLike(parsed)) {
    throw new Error('Checklist must be a JSON object keyed by checklist item ID')
  }
  return parsed
}

/**
 * Builds the checklist PATCH value from the raw `checklist` JSON plus the typed add, check,
 * uncheck, and remove lists. Returns undefined when none were given. An item ID may appear in only
 * one of them, so a request never both edits and deletes the same item.
 */
function buildChecklist(params: MicrosoftPlannerToolParams): Record<string, unknown> | undefined {
  const hasRawChecklist = Boolean(params.checklist)
  const checklist: Record<string, unknown> = hasRawChecklist
    ? { ...parseRawChecklist(params.checklist) }
    : {}

  const setItem = (itemId: string, value: unknown) => {
    if (Object.hasOwn(checklist, itemId)) {
      throw new Error(`Checklist item ${itemId} is changed more than once in this update`)
    }
    checklist[itemId] = value
  }

  for (const itemId of parsePlannerIdList(params.checkChecklistItemIds)) {
    setItem(itemId, { '@odata.type': CHECKLIST_ITEM_TYPE, isChecked: true })
  }
  for (const itemId of parsePlannerIdList(params.uncheckChecklistItemIds)) {
    setItem(itemId, { '@odata.type': CHECKLIST_ITEM_TYPE, isChecked: false })
  }
  for (const itemId of parsePlannerIdList(params.removeChecklistItemIds)) {
    setItem(itemId, null)
  }
  for (const title of parsePlannerTitleList(params.addChecklistItems)) {
    setItem(generateId(), { '@odata.type': CHECKLIST_ITEM_TYPE, title, isChecked: false })
  }

  if (!hasRawChecklist && Object.keys(checklist).length === 0) {
    return undefined
  }
  return checklist
}

export const updateTaskDetailsTool: ToolConfig<
  MicrosoftPlannerToolParams,
  MicrosoftPlannerUpdateTaskDetailsResponse
> = {
  id: 'microsoft_planner_update_task_details',
  name: 'Update Microsoft Planner Task Details',
  description:
    'Update task details in Microsoft Planner: description, checklist items (add, check, uncheck, or remove), references, and preview type',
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
      description: 'The ID of the task (e.g., "pbT5K2OVkkO1M7r5bfsJ6JgAGD5m")',
    },
    etag: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'The ETag value from the task details to update (If-Match header)',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description: 'The description of the task',
    },
    checklist: {
      type: 'object',
      required: false,
      visibility: 'user-only',
      description: 'Checklist items as a JSON object',
    },
    addChecklistItems: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Titles of new checklist items to add, as an array or one title per line (e.g., ["Draft outline", "Send for review"])',
      items: { type: 'string' },
    },
    checkChecklistItemIds: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description:
        'IDs of existing checklist items to mark as checked, as an array or a comma-separated string (IDs are the checklist keys from Get Task Details)',
      items: { type: 'string' },
    },
    uncheckChecklistItemIds: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description:
        'IDs of existing checklist items to mark as unchecked, as an array or a comma-separated string',
      items: { type: 'string' },
    },
    removeChecklistItemIds: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description:
        'IDs of existing checklist items to remove, as an array or a comma-separated string',
      items: { type: 'string' },
    },
    references: {
      type: 'object',
      required: false,
      visibility: 'user-only',
      description: 'References as a JSON object',
    },
    previewType: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description: 'Preview type: automatic, noPreview, checklist, description, or reference',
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
    method: 'PATCH',
    headers: (params) => {
      if (!params.accessToken) {
        throw new Error('Access token is required')
      }
      if (!params.etag) {
        throw new Error('ETag is required for update operations')
      }

      let cleanedEtag = params.etag.trim()

      logger.info('ETag processing:', {
        original: params.etag,
        originalLength: params.etag.length,
      })

      while (cleanedEtag.startsWith('"') && cleanedEtag.endsWith('"')) {
        cleanedEtag = cleanedEtag.slice(1, -1)
        logger.info('Removed surrounding quotes:', cleanedEtag)
      }

      if (cleanedEtag.includes('\\"')) {
        cleanedEtag = cleanedEtag.replace(/\\"/g, '"')
        logger.info('Unescaped quotes:', cleanedEtag)
      }

      if (!/^W\/".+"$/.test(cleanedEtag)) {
        logger.warn(
          'Unexpected ETag format for If-Match. For plannerTaskDetails, use the ETag from GET /planner/tasks/{id}/details.',
          {
            cleanedEtag,
          }
        )
      }

      logger.info(`Using If-Match header: ${cleanedEtag}`)

      return {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
        'If-Match': cleanedEtag,
      }
    },
    body: (params) => {
      const body: Record<string, any> = {}

      if (params.description !== undefined) {
        body.description = params.description
      }

      const checklist = buildChecklist(params)
      if (checklist) {
        body.checklist = checklist
      }

      if (params.references) {
        try {
          body.references =
            typeof params.references === 'string'
              ? JSON.parse(params.references)
              : params.references
        } catch {
          throw new Error('References must be valid JSON')
        }
      }

      if (params.previewType) {
        body.previewType = params.previewType
      }

      if (Object.keys(body).length === 0) {
        throw new Error('At least one field must be provided to update')
      }

      logger.info('Updating task details with body:', body)
      return body
    },
  },

  transformResponse: async (response: Response, params?: MicrosoftPlannerToolParams) => {
    // Prefer: return=representation requests a body, but the service may still return
    // 204 No Content for some tenants/requests
    const text = await response.text()
    if (!text || text.trim() === '') {
      logger.info('Update successful but no response body returned (204 No Content)')
      return {
        success: true,
        output: {
          taskDetails: {} as PlannerTaskDetails,
          metadata: {
            taskId: params?.taskId?.trim(),
          },
        },
      }
    }

    const taskDetails = JSON.parse(text)
    logger.info('Updated task details:', taskDetails)

    const result: MicrosoftPlannerUpdateTaskDetailsResponse = {
      success: true,
      output: {
        taskDetails,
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
      description: 'Whether the task details were updated successfully',
    },
    taskDetails: {
      type: 'object',
      description: 'The updated task details object with all properties',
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
