import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoDeletedResponse, KlaviyoListIdParams } from '@/tools/klaviyo/types'
import { KLAVIYO_OAUTH, klaviyoHeaders, klaviyoUrl } from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/delete_list */
export const klaviyoDeleteListTool: ToolConfig<KlaviyoListIdParams, KlaviyoDeletedResponse> = {
  id: 'klaviyo_delete_list',
  name: 'Klaviyo Delete List',
  description: 'Delete a Klaviyo list by ID.',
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
      description: 'ID of the list to delete',
    },
  },
  request: {
    url: (params) => klaviyoUrl(`/lists/${safeUrlPathSegment(params.listId, 'listId')}`),
    method: 'DELETE',
    headers: (params) => klaviyoHeaders(params.accessToken),
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the list was deleted' },
  },
}
