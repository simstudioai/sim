import { AUTODESK_APP_OAUTH } from '@/tools/autodesk/shared'
import type {
  DesignAutomationListActivitiesResponse,
  DesignAutomationListParams,
} from '@/tools/autodesk_design_automation/types'
import {
  DESIGN_AUTOMATION_AUTH_PARAMS,
  DESIGN_AUTOMATION_PAGE_PARAM,
  designAutomationHeaders,
  designAutomationUrl,
  NEXT_PAGE_TOKEN_OUTPUT,
  nextPageTokenOf,
  pageIds,
} from '@/tools/autodesk_design_automation/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskDesignAutomationListActivitiesTool: ToolConfig<
  DesignAutomationListParams,
  DesignAutomationListActivitiesResponse
> = {
  id: 'autodesk_design_automation_list_activities',
  name: 'Autodesk Design Automation List Activities',
  description:
    "List the fully qualified IDs of the Design Automation Activities available to the app in a region, including the app's own Activities and ones shared with it (such as AutoCAD.PlotToPDF+prod), one page at a time. Needs an app-only credential with code:all.",
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_APP_OAUTH,
  params: {
    ...DESIGN_AUTOMATION_AUTH_PARAMS,
    page: DESIGN_AUTOMATION_PAGE_PARAM,
  },
  request: {
    url: (params) => designAutomationUrl('/activities', params.page),
    method: 'GET',
    headers: (params) => designAutomationHeaders(params),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return {
      success: true,
      output: {
        activities: pageIds(data),
        nextPageToken: nextPageTokenOf(data),
      },
    }
  },
  outputs: {
    activities: {
      type: 'array',
      description:
        'Fully qualified Activity IDs (owner.name+alias), including +$LATEST entries, which cannot be used to run a WorkItem',
      items: { type: 'string', description: 'Fully qualified Activity ID' },
    },
    nextPageToken: NEXT_PAGE_TOKEN_OUTPUT,
  },
}
