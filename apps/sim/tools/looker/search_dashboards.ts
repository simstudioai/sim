import { toBooleanFromInput } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  LookerSearchDashboardsParams,
  LookerSearchDashboardsResponse,
} from '@/tools/looker/types'
import {
  LOOKER_DASHBOARD_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerPageParams,
  lookerPageQuery,
  lookerReadRequest,
  lookerText,
  lookerUrl,
  mapLookerDashboard,
  readLookerRecords,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Searches user-defined dashboards; with no criteria it lists them a page at a time.
 *
 * @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/Dashboard/search_dashboards
 */
export const lookerSearchDashboardsTool: ToolConfig<
  LookerSearchDashboardsParams,
  LookerSearchDashboardsResponse
> = {
  id: 'looker_search_dashboards',
  name: 'Looker Search Dashboards',
  description:
    'Find or list user-defined dashboards by title, description, folder, or creator. Text matches ignore case and accept % and _ wildcards',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: lookerOAuth,
  params: {
    ...lookerAuthParams,
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Match the title; use % as a wildcard (e.g. "%sales%")',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Match the description; use % as a wildcard',
    },
    folderId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only dashboards in this folder',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only dashboards created by this user',
    },
    dashboardId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Match a dashboard ID, or several separated by commas',
    },
    slug: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Match a dashboard slug',
    },
    deleted: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'true for only soft-deleted dashboards, false for only active ones',
    },
    filterOr: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Match any of the criteria instead of all of them',
    },
    ...lookerPageParams,
  },
  request: {
    ...lookerReadRequest,
    url: (params) =>
      lookerUrl(params.instanceUrl, '/dashboards/search', {
        title: lookerText(params.title),
        description: lookerText(params.description),
        folder_id: lookerText(params.folderId),
        user_id: lookerText(params.userId),
        id: lookerText(params.dashboardId),
        slug: lookerText(params.slug),
        deleted: toBooleanFromInput(params.deleted),
        filter_or: toBooleanFromInput(params.filterOr),
        ...lookerPageQuery(params),
      }),
  },
  transformResponse: async (response) => {
    const dashboards = (await readLookerRecords(response)).map(mapLookerDashboard)
    return { success: true, output: { dashboards, count: dashboards.length } }
  },
  outputs: {
    dashboards: {
      type: 'array',
      description: 'Dashboards found',
      items: { type: 'object', properties: LOOKER_DASHBOARD_PROPERTIES },
    },
    count: { type: 'number', description: 'Number of dashboards on this page' },
  },
}
