import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type {
  KlaviyoListMembershipParams,
  KlaviyoListMembershipResponse,
} from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  klaviyoHeaders,
  klaviyoTrimmed,
  klaviyoUrl,
  requireKlaviyoList,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** The list membership endpoints accept at most 1,000 profiles per call. */
const MAX_PROFILES = 1000

/** @see https://developers.klaviyo.com/en/reference/remove_profiles_from_list */
export const klaviyoRemoveProfilesFromListTool: ToolConfig<
  KlaviyoListMembershipParams,
  KlaviyoListMembershipResponse
> = {
  id: 'klaviyo_remove_profiles_from_list',
  name: 'Klaviyo Remove Profiles from List',
  description:
    'Remove up to 1,000 profiles from a Klaviyo list by profile ID. They stop getting marketing from this list, but their consent does not change.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    listId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Klaviyo list ID',
    },
    profileIds: {
      type: 'array',
      items: { type: 'string' },
      required: true,
      visibility: 'user-or-llm',
      description: 'Profile IDs, as an array or comma-separated list (at most 1,000)',
    },
  },
  request: {
    url: (params) =>
      klaviyoUrl(`/lists/${safeUrlPathSegment(params.listId, 'listId')}/relationships/profiles`),
    method: 'DELETE',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => ({
      data: requireKlaviyoList(params.profileIds, 'profileIds', MAX_PROFILES).map((id) => ({
        type: 'profile',
        id,
      })),
    }),
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: {
      listId: klaviyoTrimmed(params?.listId),
      profileIds: params ? requireKlaviyoList(params.profileIds, 'profileIds', MAX_PROFILES) : [],
    },
  }),
  outputs: {
    listId: { type: 'string', description: 'ID of the list the profiles were removed from' },
    profileIds: {
      type: 'array',
      description: 'IDs of the profiles removed',
      items: { type: 'string', description: 'Profile ID' },
    },
  },
}
