import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_CATALOG_ITEM_PROPERTIES } from '@/tools/klaviyo/outputs'
import {
  KLAVIYO_ACCESS_TOKEN_PARAM,
  KLAVIYO_CATALOG_ITEM_WRITE_PARAMS,
} from '@/tools/klaviyo/params'
import type {
  KlaviyoCatalogItemResponse,
  KlaviyoCreateCatalogItemParams,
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

/** @see https://developers.klaviyo.com/en/reference/create_catalog_item */
export const klaviyoCreateCatalogItemTool: ToolConfig<
  KlaviyoCreateCatalogItemParams,
  KlaviyoCatalogItemResponse
> = {
  id: 'klaviyo_create_catalog_item',
  name: 'Klaviyo Create Catalog Item',
  description:
    'Add a product to the Klaviyo custom catalog so it can appear in product blocks and recommendations.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    externalId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the product in your system',
    },
    title: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Product title',
    },
    description: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Product description',
    },
    url: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'URL of the product on your website',
    },
    ...KLAVIYO_CATALOG_ITEM_WRITE_PARAMS,
  },
  request: {
    url: () => klaviyoUrl('/catalog-items'),
    method: 'POST',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => {
      const { attributes, relationships } = buildKlaviyoCatalogItem(params)
      return {
        data: {
          type: 'catalog-item',
          attributes: {
            external_id: klaviyoTrimmed(params.externalId),
            integration_type: '$custom',
            catalog_type: '$default',
            ...attributes,
          },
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
      description: 'The created catalog item',
      properties: KLAVIYO_CATALOG_ITEM_PROPERTIES,
    },
  },
}
