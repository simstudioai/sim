import { AUTODESK_APP_OAUTH } from '@/tools/autodesk/shared'
import type {
  DesignAutomationListAppBundlesResponse,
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

export const autodeskDesignAutomationListAppBundlesTool: ToolConfig<
  DesignAutomationListParams,
  DesignAutomationListAppBundlesResponse
> = {
  id: 'autodesk_design_automation_list_app_bundles',
  name: 'Autodesk Design Automation List AppBundles',
  description:
    "List the fully qualified IDs of the Design Automation AppBundles available to the app in a region, including the app's own AppBundles and ones shared with it, one page at a time. Needs an app-only credential with code:all.",
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_APP_OAUTH,
  params: {
    ...DESIGN_AUTOMATION_AUTH_PARAMS,
    page: DESIGN_AUTOMATION_PAGE_PARAM,
  },
  request: {
    url: (params) => designAutomationUrl('/appbundles', params.page),
    method: 'GET',
    headers: (params) => designAutomationHeaders(params),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return {
      success: true,
      output: {
        appbundles: pageIds(data),
        nextPageToken: nextPageTokenOf(data),
      },
    }
  },
  outputs: {
    appbundles: {
      type: 'array',
      description: 'Fully qualified AppBundle IDs, such as AutoCAD.Publish2View22+prod',
      items: { type: 'string', description: 'Fully qualified AppBundle ID' },
    },
    nextPageToken: NEXT_PAGE_TOKEN_OUTPUT,
  },
}
