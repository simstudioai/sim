import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoCatalogItemIdParams, KlaviyoDeletedResponse } from '@/tools/klaviyo/types'
import { KLAVIYO_OAUTH, klaviyoHeaders, klaviyoUrl } from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/delete_catalog_item */
export const klaviyoDeleteCatalogItemTool: ToolConfig<
  KlaviyoCatalogItemIdParams,
  KlaviyoDeletedResponse
> = {
  id: 'klaviyo_delete_catalog_item',
  name: 'Klaviyo Delete Catalog Item',
  description: 'Delete a product from the Klaviyo catalog by ID.',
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
  },
  request: {
    url: (params) =>
      klaviyoUrl(`/catalog-items/${safeUrlPathSegment(params.catalogItemId, 'catalogItemId')}`),
    method: 'DELETE',
    headers: (params) => klaviyoHeaders(params.accessToken),
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the catalog item was deleted' },
  },
}
