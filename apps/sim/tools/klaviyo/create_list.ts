import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_LIST_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoCreateListParams, KlaviyoListResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  klaviyoHeaders,
  klaviyoOptionalText,
  klaviyoTrimmed,
  klaviyoUrl,
  mapKlaviyoList,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/create_list */
export const klaviyoCreateListTool: ToolConfig<KlaviyoCreateListParams, KlaviyoListResponse> = {
  id: 'klaviyo_create_list',
  name: 'Klaviyo Create List',
  description: 'Create a Klaviyo list. Klaviyo allows 150 list creations per day per account.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Name of the list',
    },
    optInProcess: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Opt-in process: single_opt_in or double_opt_in. Defaults to the account's setting.",
    },
  },
  request: {
    url: () => klaviyoUrl('/lists'),
    method: 'POST',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => {
      const optInProcess = klaviyoOptionalText(params.optInProcess)
      return {
        data: {
          type: 'list',
          attributes: {
            name: klaviyoTrimmed(params.name),
            ...(optInProcess ? { opt_in_process: optInProcess } : {}),
          },
        },
      }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { list: mapKlaviyoList(await readKlaviyoData(response)) },
  }),
  outputs: {
    list: { type: 'json', description: 'The created list', properties: KLAVIYO_LIST_PROPERTIES },
  },
}
