import { AUTODESK_APP_OAUTH } from '@/tools/autodesk/shared'
import type {
  DesignAutomationListActivityAliasesParams,
  DesignAutomationListActivityVersionsResponse,
} from '@/tools/autodesk_design_automation/types'
import {
  DESIGN_AUTOMATION_AUTH_PARAMS,
  DESIGN_AUTOMATION_PAGE_PARAM,
  designAutomationHeaders,
  designAutomationUrl,
  NEXT_PAGE_TOKEN_OUTPUT,
  nextPageTokenOf,
  pageItems,
  unqualifiedActivitySegment,
} from '@/tools/autodesk_design_automation/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskDesignAutomationListActivityVersionsTool: ToolConfig<
  DesignAutomationListActivityAliasesParams,
  DesignAutomationListActivityVersionsResponse
> = {
  id: 'autodesk_design_automation_list_activity_versions',
  name: 'Autodesk Design Automation List Activity Versions',
  description:
    "List the version numbers of one of the app's own Design Automation Activities, one page at a time. Use with List Activity Aliases to see which version each alias points to. Needs an app-only credential with code:all.",
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_APP_OAUTH,
  params: {
    ...DESIGN_AUTOMATION_AUTH_PARAMS,
    activityName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        "Unqualified name of one of the app's own Activities, without owner or alias, e.g. MyActivity",
    },
    page: DESIGN_AUTOMATION_PAGE_PARAM,
  },
  request: {
    url: (params) =>
      designAutomationUrl(
        `/activities/${unqualifiedActivitySegment(params.activityName)}/versions`,
        params.page
      ),
    method: 'GET',
    headers: (params) => designAutomationHeaders(params),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return {
      success: true,
      output: {
        versions: pageItems(data).filter(
          (version): version is number => typeof version === 'number'
        ),
        nextPageToken: nextPageTokenOf(data),
      },
    }
  },
  outputs: {
    versions: {
      type: 'array',
      description: 'Version numbers of the Activity',
      items: { type: 'number', description: 'Activity version number' },
    },
    nextPageToken: NEXT_PAGE_TOKEN_OUTPUT,
  },
}
