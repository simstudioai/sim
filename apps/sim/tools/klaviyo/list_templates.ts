import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_NEXT_CURSOR_OUTPUT, KLAVIYO_TEMPLATE_PROPERTIES } from '@/tools/klaviyo/outputs'
import {
  KLAVIYO_ACCESS_TOKEN_PARAM,
  klaviyoFilterParam,
  klaviyoPageParams,
  klaviyoSortParam,
} from '@/tools/klaviyo/params'
import type { KlaviyoListTemplatesParams, KlaviyoTemplatesResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoTemplate,
  readKlaviyoPage,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/get_templates */
export const klaviyoListTemplatesTool: ToolConfig<
  KlaviyoListTemplatesParams,
  KlaviyoTemplatesResponse
> = {
  id: 'klaviyo_list_templates',
  name: 'Klaviyo List Templates',
  description:
    'List Klaviyo email templates, up to 10 per page with their HTML, optionally filtered by name, ID, or date.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    ...klaviyoFilterParam(
      'id (any, equals); name (any, contains, equals); created and updated (equals, greater-or-equal, greater-than, less-or-equal, less-than)',
      'contains(name,"Newsletter")'
    ),
    ...klaviyoSortParam('created, id, name, updated'),
    includeDefinition: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include the drag-and-drop definition of SYSTEM_DRAGGABLE templates',
    },
    ...klaviyoPageParams(10, 10),
  },
  request: {
    url: (params) =>
      klaviyoUrl('/templates', {
        filter: params.filter,
        sort: params.sort,
        'additional-fields[template]': params.includeDefinition ? 'definition' : undefined,
        'page[size]': params.pageSize,
        'page[cursor]': params.pageCursor,
      }),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => {
    const { items, nextCursor } = await readKlaviyoPage(response)
    return { success: true, output: { templates: items.map(mapKlaviyoTemplate), nextCursor } }
  },
  outputs: {
    templates: {
      type: 'array',
      description: 'Templates on this page',
      items: { type: 'json', properties: KLAVIYO_TEMPLATE_PROPERTIES },
    },
    nextCursor: KLAVIYO_NEXT_CURSOR_OUTPUT,
  },
}
