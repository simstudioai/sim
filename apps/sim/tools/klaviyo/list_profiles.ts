import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_NEXT_CURSOR_OUTPUT, KLAVIYO_PROFILE_PROPERTIES } from '@/tools/klaviyo/outputs'
import {
  KLAVIYO_ACCESS_TOKEN_PARAM,
  KLAVIYO_PROFILE_ADDITIONAL_FIELDS_PARAM,
  klaviyoFilterParam,
  klaviyoPageParams,
  klaviyoSortParam,
} from '@/tools/klaviyo/params'
import type { KlaviyoListProfilesParams, KlaviyoListProfilesResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoProfileAdditionalFields,
  klaviyoUrl,
  mapKlaviyoProfile,
  readKlaviyoPage,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/get_profiles */
export const klaviyoListProfilesTool: ToolConfig<
  KlaviyoListProfilesParams,
  KlaviyoListProfilesResponse
> = {
  id: 'klaviyo_list_profiles',
  name: 'Klaviyo List Profiles',
  description:
    'List Klaviyo profiles one page at a time, optionally filtered by email, phone number, external ID, or created and updated dates.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    ...klaviyoFilterParam(
      'id and email and phone_number and external_id (any, equals); _kx (equals); created and updated (greater-than, less-than); subscriptions.email.marketing.suppression.reason and .list_suppressions.reason and .list_suppressions.list_id (equals); subscriptions.email.marketing.suppression.timestamp and .list_suppressions.timestamp (greater-or-equal, greater-than, less-or-equal, less-than)',
      'equals(email,"sarah.mason@klaviyo-demo.com")'
    ),
    ...klaviyoSortParam(
      'created, email, id, updated, subscriptions.email.marketing.suppression.timestamp, subscriptions.email.marketing.list_suppressions.timestamp'
    ),
    ...KLAVIYO_PROFILE_ADDITIONAL_FIELDS_PARAM,
    ...klaviyoPageParams(20, 100),
  },
  request: {
    url: (params) =>
      klaviyoUrl('/profiles', {
        filter: params.filter,
        sort: params.sort,
        'additional-fields[profile]': klaviyoProfileAdditionalFields(params.additionalFields),
        'page[size]': params.pageSize,
        'page[cursor]': params.pageCursor,
      }),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => {
    const { items, nextCursor } = await readKlaviyoPage(response)
    return { success: true, output: { profiles: items.map(mapKlaviyoProfile), nextCursor } }
  },
  outputs: {
    profiles: {
      type: 'array',
      description: 'Profiles on this page',
      items: { type: 'json', properties: KLAVIYO_PROFILE_PROPERTIES },
    },
    nextCursor: KLAVIYO_NEXT_CURSOR_OUTPUT,
  },
}
