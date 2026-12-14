import type {
  IntuneListManagedAppsParams,
  IntuneListManagedAppsResponse,
} from '@/tools/intune/types'
import { INTUNE_MOBILE_APP_PROPERTIES, INTUNE_NEXT_LINK_OUTPUT } from '@/tools/intune/types'
import {
  buildIntuneCollectionUrl,
  INTUNE_AUTH_PARAMS,
  INTUNE_PAGE_PARAMS,
  intuneHeaders,
  mapIntuneMobileApp,
  readIntunePage,
} from '@/tools/intune/utils'
import type { ToolConfig } from '@/tools/types'

const MOBILE_APPS_PATH = 'deviceAppManagement/mobileApps'

/** The fields mapIntuneMobileApp reads, so large ones such as `largeIcon` stay out of the page. */
const MOBILE_APP_SELECT =
  'id,displayName,description,publisher,developer,owner,isFeatured,publishingState,createdDateTime,lastModifiedDateTime,informationUrl,privacyInformationUrl'

export const intuneListManagedAppsTool: ToolConfig<
  IntuneListManagedAppsParams,
  IntuneListManagedAppsResponse
> = {
  id: 'intune_list_managed_apps',
  name: 'Microsoft Intune List Managed Apps',
  description:
    'Read one page of the apps an organization manages and deploys through Microsoft Intune',
  version: '1.0.0',
  effect: 'read',
  oauth: { required: true, provider: 'microsoft-intune' },
  params: {
    ...INTUNE_AUTH_PARAMS,
    ...INTUNE_PAGE_PARAMS,
  },
  request: {
    url: (params) => {
      const url = new URL(buildIntuneCollectionUrl(MOBILE_APPS_PATH, params))
      // A Graph nextLink already carries the first page's $select.
      if (!params.nextLink?.trim()) url.searchParams.set('$select', MOBILE_APP_SELECT)
      return url.toString()
    },
    method: 'GET',
    headers: intuneHeaders,
    redirectPolicy: () => ({ mode: 'standard', sendCredentialsOnCrossOriginRedirect: false }),
  },
  transformResponse: async (response, _params, context) => {
    const page = await readIntunePage(response, MOBILE_APPS_PATH, mapIntuneMobileApp, context)
    return { success: true, output: { managedApps: page.items, nextLink: page.nextLink } }
  },
  outputs: {
    managedApps: {
      type: 'array',
      description: 'List Managed Apps',
      items: { type: 'object', properties: INTUNE_MOBILE_APP_PROPERTIES },
    },
    nextLink: INTUNE_NEXT_LINK_OUTPUT,
  },
}
