import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  KLAVIYO_CATALOG_ITEM_PROPERTIES,
  KLAVIYO_NEXT_CURSOR_OUTPUT,
} from '@/tools/klaviyo/outputs'
import {
  KLAVIYO_ACCESS_TOKEN_PARAM,
  klaviyoFilterParam,
  klaviyoPageParams,
  klaviyoSortParam,
} from '@/tools/klaviyo/params'
import type {
  KlaviyoCatalogItemsResponse,
  KlaviyoListCatalogItemsParams,
} from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoCatalogItem,
  readKlaviyoPage,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/get_catalog_items */
export const klaviyoListCatalogItemsTool: ToolConfig<
  KlaviyoListCatalogItemsParams,
  KlaviyoCatalogItemsResponse
> = {
  id: 'klaviyo_list_catalog_items',
  name: 'Klaviyo List Catalog Items',
  description:
    'List products in the Klaviyo catalog, up to 100 per page, optionally filtered by IDs, category, title, or published state.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    ...klaviyoFilterParam(
      'ids (any); category.id (equals); title (contains); published (equals)',
      'contains(title,"shirt")'
    ),
    ...klaviyoSortParam('created'),
    ...klaviyoPageParams(100, 100),
  },
  request: {
    url: (params) =>
      klaviyoUrl('/catalog-items', {
        filter: params.filter,
        sort: params.sort,
        'page[size]': params.pageSize,
        'page[cursor]': params.pageCursor,
      }),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => {
    const { items, nextCursor } = await readKlaviyoPage(response)
    return { success: true, output: { items: items.map(mapKlaviyoCatalogItem), nextCursor } }
  },
  outputs: {
    items: {
      type: 'array',
      description: 'Catalog items on this page',
      items: { type: 'json', properties: KLAVIYO_CATALOG_ITEM_PROPERTIES },
    },
    nextCursor: KLAVIYO_NEXT_CURSOR_OUTPUT,
  },
}
