import type {
  DesignAutomationWorkItemIdParams,
  DesignAutomationWorkItemReportResponse,
} from '@/tools/autodesk_design_automation/types'
import {
  AUTODESK_DESIGN_AUTOMATION_OAUTH,
  DESIGN_AUTOMATION_AUTH_PARAMS,
} from '@/tools/autodesk_design_automation/utils'
import type { InternalToolConfig } from '@/tools/types'

export const autodeskDesignAutomationGetWorkItemReportTool: InternalToolConfig<
  DesignAutomationWorkItemIdParams,
  DesignAutomationWorkItemReportResponse
> = {
  id: 'autodesk_design_automation_get_work_item_report',
  name: 'Autodesk Design Automation Get WorkItem Report',
  description:
    'Read the report (report.txt) of a finished Design Automation WorkItem as text: the engine log that explains a success or a failed* status. Use the region it was submitted to. Reports are kept for 3 days and read up to 5 MB.',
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
  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      region: params.region,
      credentialRegion: params.credentialRegion,
      workItemId: params.workItemId,
    }),
  },
  outputs: {
    id: { type: 'string', description: 'WorkItem ID' },
    status: { type: 'string', description: 'WorkItem status, e.g. success or failedInstructions' },
    report: { type: 'string', description: 'Report text (the engine log)' },
    reportUrl: {
      type: 'string',
      description: 'Signed URL the report was read from; it expires',
    },
  },
}
