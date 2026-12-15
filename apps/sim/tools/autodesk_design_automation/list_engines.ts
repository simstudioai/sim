import { AUTODESK_APP_OAUTH } from '@/tools/autodesk/shared'
import type {
  DesignAutomationListEnginesResponse,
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

export const autodeskDesignAutomationListEnginesTool: ToolConfig<
  DesignAutomationListParams,
  DesignAutomationListEnginesResponse
> = {
  id: 'autodesk_design_automation_list_engines',
  name: 'Autodesk Design Automation List Engines',
  description:
    'List the fully qualified IDs of the Design Automation engines (AutoCAD, Revit, Inventor, 3ds Max, Fusion) available in a region, one page at a time. Needs an app-only credential with code:all.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_APP_OAUTH,
  params: {
    ...DESIGN_AUTOMATION_AUTH_PARAMS,
    page: DESIGN_AUTOMATION_PAGE_PARAM,
  },
  request: {
    url: (params) => designAutomationUrl('/engines', params.page),
    method: 'GET',
    headers: (params) => designAutomationHeaders(params),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return {
      success: true,
      output: {
        engines: pageIds(data),
        nextPageToken: nextPageTokenOf(data),
      },
    }
  },
  outputs: {
    engines: {
      type: 'array',
      description: 'Fully qualified engine IDs, such as Autodesk.Revit+2024',
      items: { type: 'string', description: 'Fully qualified engine ID' },
    },
    nextPageToken: NEXT_PAGE_TOKEN_OUTPUT,
  },
}
