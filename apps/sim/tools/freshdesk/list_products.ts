import { FRESHDESK_PRODUCT_PROPERTIES } from '@/tools/freshdesk/outputs'
import type { FreshdeskAuthParams, FreshdeskProductsResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskListProductsTool: ToolConfig<FreshdeskAuthParams, FreshdeskProductsResponse> =
  {
    id: 'freshdesk_list_products',
    name: 'Freshdesk List Products',
    description: 'List the products the helpdesk supports. Needs an admin API key.',
    version: '1.0.0',
    effect: 'read',
    oauth: FRESHDESK_OAUTH,
    errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
    params: { ...FRESHDESK_AUTH_PARAMS },
    request: {
      ...FRESHDESK_READ,
      url: (params) => freshdeskUrl(params.domain, '/products'),
    },
    transformResponse: async (response) => ({
      success: true,
      output: { products: mapFreshdeskList(await response.json(), FRESHDESK_PRODUCT_PROPERTIES) },
    }),
    outputs: {
      products: {
        type: 'array',
        description: 'Products',
        items: { type: 'object', properties: FRESHDESK_PRODUCT_PROPERTIES },
      },
    },
  }
