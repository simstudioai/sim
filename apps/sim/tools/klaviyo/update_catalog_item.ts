import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_CATALOG_ITEM_PROPERTIES } from '@/tools/klaviyo/outputs'
import {
  KLAVIYO_ACCESS_TOKEN_PARAM,
  KLAVIYO_CATALOG_ITEM_WRITE_PARAMS,
} from '@/tools/klaviyo/params'
import type {
  KlaviyoCatalogItemResponse,
  KlaviyoUpdateCatalogItemParams,
} from '@/tools/klaviyo/types'
import {
  buildKlaviyoCatalogItem,
  KLAVIYO_OAUTH,
  klaviyoHeaders,
  klaviyoTrimmed,
  klaviyoUrl,
  mapKlaviyoCatalogItem,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/update_catalog_item */
export const klaviyoUpdateCatalogItemTool: ToolConfig<
  KlaviyoUpdateCatalogItemParams,
  KlaviyoCatalogItemResponse
> = {
  id: 'klaviyo_update_catalog_item',
  name: 'Klaviyo Update Catalog Item',
  description:
    'Update a product in the Klaviyo catalog, such as its price, title, images, or published state.',
  version: '1.0.0',
  effect: 'write',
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
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New product title',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New product description',
    },
    url: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New product URL',
    },
    ...KLAVIYO_CATALOG_ITEM_WRITE_PARAMS,
  },
  request: {
    url: (params) =>
      klaviyoUrl(`/catalog-items/${safeUrlPathSegment(params.catalogItemId, 'catalogItemId')}`),
    method: 'PATCH',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => {
      const { attributes, relationships } = buildKlaviyoCatalogItem(params)
      return {
        data: {
          type: 'catalog-item',
          id: klaviyoTrimmed(params.catalogItemId),
          attributes,
          ...(relationships ? { relationships } : {}),
        },
      }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { item: mapKlaviyoCatalogItem(await readKlaviyoData(response)) },
  }),
  outputs: {
    item: {
      type: 'json',
      description: 'The updated catalog item',
      properties: KLAVIYO_CATALOG_ITEM_PROPERTIES,
    },
  },
}
