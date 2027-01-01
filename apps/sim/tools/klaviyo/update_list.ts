import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_LIST_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoListResponse, KlaviyoUpdateListParams } from '@/tools/klaviyo/types'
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
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/update_list */
export const klaviyoUpdateListTool: ToolConfig<KlaviyoUpdateListParams, KlaviyoListResponse> = {
  id: 'klaviyo_update_list',
  name: 'Klaviyo Update List',
  description: 'Rename a Klaviyo list or change its opt-in process.',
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
      description: 'ID of the list to update',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New name of the list',
    },
    optInProcess: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Opt-in process: single_opt_in or double_opt_in',
    },
  },
  request: {
    url: (params) => klaviyoUrl(`/lists/${safeUrlPathSegment(params.listId, 'listId')}`),
    method: 'PATCH',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => {
      const name = klaviyoOptionalText(params.name)
      const optInProcess = klaviyoOptionalText(params.optInProcess)
      return {
        data: {
          type: 'list',
          id: klaviyoTrimmed(params.listId),
          attributes: {
            ...(name ? { name } : {}),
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
    list: { type: 'json', description: 'The updated list', properties: KLAVIYO_LIST_PROPERTIES },
  },
}
