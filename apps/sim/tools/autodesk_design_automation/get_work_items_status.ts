import { toArray, toRecord } from '@sim/utils/object'
import type {
  DesignAutomationWorkItemStatusError,
  DesignAutomationWorkItemsStatusParams,
  DesignAutomationWorkItemsStatusResponse,
} from '@/tools/autodesk_design_automation/types'
import {
  AUTODESK_DESIGN_AUTOMATION_OAUTH,
  DESIGN_AUTOMATION_AUTH_PARAMS,
  designAutomationHeaders,
  designAutomationUrl,
  mapWorkItemStatus,
  WORK_ITEM_OUTPUTS,
} from '@/tools/autodesk_design_automation/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** POST workitems/status accepts at most 50 WorkItem IDs per call. */
const MAX_WORK_ITEM_IDS = 50

/** WorkItem IDs from a list, a JSON array string, or comma/newline-separated text, deduplicated. */
function parseWorkItemIds(value: DesignAutomationWorkItemsStatusParams['workItemIds']): string[] {
  let raw: unknown[] = []
  if (Array.isArray(value)) {
    raw = value
  } else if (typeof value === 'string') {
    const text = value.trim()
    if (text.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(text)
        raw = Array.isArray(parsed) ? parsed : []
      } catch {
        throw new Error('WorkItem IDs must be a JSON array of strings or comma-separated IDs')
      }
    } else {
      raw = text.split(/[\s,]+/)
    }
  }
  const ids = [
    ...new Set(raw.filter((id): id is string => typeof id === 'string').map((id) => id.trim())),
  ].filter(Boolean)
  if (ids.length === 0) throw new Error('At least one WorkItem ID is required')
  if (ids.length > MAX_WORK_ITEM_IDS) {
    throw new Error(
      `Design Automation checks at most ${MAX_WORK_ITEM_IDS} WorkItems per call; got ${ids.length}`
    )
  }
  return ids
}

function mapStatusErrors(value: unknown): DesignAutomationWorkItemStatusError[] {
  return Object.entries(toRecord(value)).map(([id, message]) => ({
    id,
    message: typeof message === 'string' ? message : JSON.stringify(message),
  }))
}

export const autodeskDesignAutomationGetWorkItemsStatusTool: ToolConfig<
  DesignAutomationWorkItemsStatusParams,
  DesignAutomationWorkItemsStatusResponse
> = {
  id: 'autodesk_design_automation_get_work_items_status',
  name: 'Autodesk Design Automation Get WorkItems Status',
  description:
    'Get the status, report URLs, and statistics of up to 50 Design Automation WorkItems in one call, without using the per-app limit on single status checks. Use the region they were submitted to. Status is kept for 3 days after a WorkItem finishes; IDs with no status come back in statusErrors.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_DESIGN_AUTOMATION_OAUTH,
  params: {
    ...DESIGN_AUTOMATION_AUTH_PARAMS,
    workItemIds: {
      type: 'array',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Up to 50 WorkItem IDs, as a list or comma-separated text, e.g. ["03d65402faeb4409ac672f341462f689"]',
      items: { type: 'string', description: 'WorkItem ID' },
    },
  },
  request: {
    url: () => designAutomationUrl('/workitems/status'),
    method: 'POST',
    headers: (params) => designAutomationHeaders(params, 'application/json'),
    body: (params) => JSON.stringify(parseWorkItemIds(params.workItemIds)),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        workItems: toArray(data.results).map(mapWorkItemStatus),
        statusErrors: mapStatusErrors(data.errors),
      },
    }
  },
  outputs: {
    workItems: {
      type: 'array',
      description: 'Status of each WorkItem found',
      items: { type: 'object', properties: WORK_ITEM_OUTPUTS },
    },
    statusErrors: {
      type: 'array',
      description: 'WorkItem IDs whose status could not be read, such as Not found',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'WorkItem ID' },
          message: { type: 'string', description: 'Why its status could not be read' },
        },
      },
    },
  },
}
