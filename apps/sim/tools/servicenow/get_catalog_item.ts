import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowGetCatalogItemParams,
  ServiceNowGetCatalogItemResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  isRecord,
  normalizeInstanceUrl,
  parseServiceNowResponse,
  readRecordArray,
  readString,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getCatalogItemTool: ToolConfig<
  ServiceNowGetCatalogItemParams,
  ServiceNowGetCatalogItemResponse
> = {
  id: 'servicenow_get_catalog_item',
  name: 'Get ServiceNow Catalog Item',
  description:
    'Retrieve one service catalog item, including the variables it asks for, through the Service Catalog API. Read the variables before ordering the item, adding it to the cart, or submitting it as a record producer.',
  version: '1.0.0',
  effect: 'read',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: {
    ...authParams,
    catalogItemSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'sys_id of the catalog item to retrieve. Use List ServiceNow Catalog Items to find it.',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const itemSysId = params.catalogItemSysId?.trim()
      if (!itemSysId) {
        throw new Error('A catalog item sys_id is required')
      }
      return `${baseUrl}/api/sn_sc/servicecatalog/items/${safeUrlPathSegment(itemSysId, 'catalogItemSysId')}`
    },
    method: 'GET',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const item = isRecord(data.result) ? data.result : null

    return {
      success: true,
      output: {
        item,
        sysId: item ? readString(item, 'sys_id') : null,
        name: item ? readString(item, 'name') : null,
        shortDescription: item ? readString(item, 'short_description') : null,
        variables: item ? readRecordArray(item, 'variables') : [],
      },
    }
  },

  outputs: {
    item: {
      type: 'json',
      description:
        'The full catalog item as the Service Catalog API returns it: sys_id, name, short_description, description, type, sys_class_name, category {sys_id, title}, categories, catalogs [{sys_id, title}], price and currency fields, show_price, show_quantity, picture, icon, client_script, ui_policy, data_lookup, and variables',
      nullable: true,
    },
    sysId: { type: 'string', description: 'Catalog item sys_id', nullable: true },
    name: { type: 'string', description: 'Catalog item name', nullable: true },
    shortDescription: {
      type: 'string',
      description: 'Brief description of the item',
      nullable: true,
    },
    variables: {
      type: 'array',
      description:
        'Variables associated with the item, as the instance returns them. Their names are the keys to send in the variables of an order, cart add, or record producer submission. ServiceNow does not document the shape of each entry',
    },
  },
}
