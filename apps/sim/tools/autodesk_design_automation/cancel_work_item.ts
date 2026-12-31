import type {
  DesignAutomationCancelWorkItemResponse,
  DesignAutomationWorkItemIdParams,
} from '@/tools/autodesk_design_automation/types'
import {
  AUTODESK_DESIGN_AUTOMATION_OAUTH,
  DESIGN_AUTOMATION_AUTH_PARAMS,
  designAutomationHeaders,
  designAutomationUrl,
} from '@/tools/autodesk_design_automation/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const autodeskDesignAutomationCancelWorkItemTool: ToolConfig<
  DesignAutomationWorkItemIdParams,
  DesignAutomationCancelWorkItemResponse
> = {
  id: 'autodesk_design_automation_cancel_work_item',
  name: 'Autodesk Design Automation Cancel WorkItem',
  description:
    'Cancel a Design Automation WorkItem. A queued WorkItem is removed and never runs; a running one may or may not be stopped; a finished one is unaffected. Check Get WorkItem Status for the outcome.',
  version: '1.0.0',
  effect: 'write',
  oauth: AUTODESK_DESIGN_AUTOMATION_OAUTH,
  params: {
    ...DESIGN_AUTOMATION_AUTH_PARAMS,
    workItemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the WorkItem to cancel',
    },
  },
  request: {
    url: (params) =>
      designAutomationUrl(`/workitems/${safeUrlPathSegment(params.workItemId, 'WorkItem ID')}`),
    method: 'DELETE',
    headers: (params) => designAutomationHeaders(params),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  transformResponse: async (_response, params) => ({
    success: true,
    output: { id: params?.workItemId.trim() ?? '' },
  }),
  outputs: {
    id: { type: 'string', description: 'ID of the WorkItem the cancel request was sent for' },
  },
}
