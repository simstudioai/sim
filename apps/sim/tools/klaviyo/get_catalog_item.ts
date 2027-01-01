import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_CATALOG_ITEM_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoCatalogItemIdParams, KlaviyoCatalogItemResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoCatalogItem,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/get_catalog_item */
export const klaviyoGetCatalogItemTool: ToolConfig<
  KlaviyoCatalogItemIdParams,
  KlaviyoCatalogItemResponse
> = {
  id: 'klaviyo_get_catalog_item',
  name: 'Klaviyo Get Catalog Item',
  description: 'Get a product from the Klaviyo catalog by ID.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    catalogItemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Catalog item ID in the form $custom:::$default:::{external ID}',
    },
  },
  request: {
    url: (params) =>
      klaviyoUrl(`/catalog-items/${safeUrlPathSegment(params.catalogItemId, 'catalogItemId')}`),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { item: mapKlaviyoCatalogItem(await readKlaviyoData(response)) },
  }),
  outputs: {
    item: {
      type: 'json',
      description: 'The catalog item',
      properties: KLAVIYO_CATALOG_ITEM_PROPERTIES,
    },
  },
}
