import type {
  DesignAutomationWorkItemIdParams,
  DesignAutomationWorkItemResponse,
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
import { safeUrlPathSegment } from '@/tools/url-path'

export const autodeskDesignAutomationGetWorkItemTool: ToolConfig<
  DesignAutomationWorkItemIdParams,
  DesignAutomationWorkItemResponse
> = {
  id: 'autodesk_design_automation_get_work_item',
  name: 'Autodesk Design Automation Get WorkItem Status',
  description:
    'Get the status, report URL, and statistics of a Design Automation WorkItem. Use the region it was submitted to. Status is kept for 3 days after the WorkItem finishes, and status checks are limited to 150 per minute per app.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_DESIGN_AUTOMATION_OAUTH,
  params: {
    ...DESIGN_AUTOMATION_AUTH_PARAMS,
    workItemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'WorkItem ID returned when the WorkItem was submitted',
    },
  },
  request: {
    url: (params) =>
      designAutomationUrl(`/workitems/${safeUrlPathSegment(params.workItemId, 'WorkItem ID')}`),
    method: 'GET',
    headers: (params) => designAutomationHeaders(params),
    // 429 carries Retry-After; the executor waits it out before giving up.
    retry: { enabled: true, maxRetries: 3, initialDelayMs: 2000, maxDelayMs: 60_000 },
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  transformResponse: async (response) => ({
    success: true,
    output: mapWorkItemStatus(await response.json()),
  }),
  outputs: WORK_ITEM_OUTPUTS,
}
