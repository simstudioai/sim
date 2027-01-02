import { toBooleanFromInput } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { LookerSearchLooksParams, LookerSearchLooksResponse } from '@/tools/looker/types'
import {
  LOOKER_LOOK_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerPageParams,
  lookerPageQuery,
  lookerReadRequest,
  lookerText,
  lookerUrl,
  mapLookerLook,
  readLookerRecords,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Searches Looks; with no criteria it lists them a page at a time.
 *
 * @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/Look/search_looks
 */
export const lookerSearchLooksTool: ToolConfig<LookerSearchLooksParams, LookerSearchLooksResponse> =
  {
    id: 'looker_search_looks',
    name: 'Looker Search Looks',
    description:
      'Find or list saved Looks by title, description, folder, creator, or query. Text matches ignore case and accept % and _ wildcards',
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
        description: 'Match the title; use % as a wildcard (e.g. "%revenue%")',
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
        description: 'Only Looks in this folder',
      },
      userId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Only Looks created by this user',
      },
      lookId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Match a Look ID, or several separated by commas',
      },
      queryId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Only Looks that use this query',
      },
      deleted: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'true for only soft-deleted Looks',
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
        lookerUrl(params.instanceUrl, '/looks/search', {
          title: lookerText(params.title),
          description: lookerText(params.description),
          folder_id: lookerText(params.folderId),
          user_id: lookerText(params.userId),
          id: lookerText(params.lookId),
          query_id: lookerText(params.queryId),
          deleted: toBooleanFromInput(params.deleted),
          filter_or: toBooleanFromInput(params.filterOr),
          ...lookerPageQuery(params),
        }),
    },
    transformResponse: async (response) => {
      const looks = (await readLookerRecords(response)).map(mapLookerLook)
      return { success: true, output: { looks, count: looks.length } }
    },
    outputs: {
      looks: {
        type: 'array',
        description: 'Looks found',
        items: { type: 'object', properties: LOOKER_LOOK_PROPERTIES },
      },
      count: { type: 'number', description: 'Number of Looks on this page' },
    },
  }
