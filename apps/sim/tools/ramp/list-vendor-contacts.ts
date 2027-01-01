import type {
  RampListVendorContactsParams,
  RampListVendorContactsResponse,
} from '@/tools/ramp/types'
import { RAMP_VENDOR_CONTACT_PROPERTIES } from '@/tools/ramp/types'
import {
  appendRampPagination,
  buildRampHeaders,
  getRampPagination,
  parseRampResponse,
  projectVendorContact,
} from '@/tools/ramp/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const rampListVendorContactsTool: ToolConfig<
  RampListVendorContactsParams,
  RampListVendorContactsResponse
> = {
  id: 'ramp_list_vendor_contacts',
  name: 'Ramp List Vendor Contacts',
  description: 'List the contacts of a vendor in one page in Ramp',
  version: '1.0.0',
  effect: 'read',
  oauth: { required: true, provider: 'ramp' },
  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'Ramp OAuth access token',
    },
    vendor_id: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Vendor id',
    },
    start: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Next cursor from the previous response',
    },
    page_size: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page, from 2 to 100 (default 20)',
    },
  },
  request: {
    url: (params) => {
      const query = new URLSearchParams()
      appendRampPagination(query, params)
      return `https://api.ramp.com/developer/v1/vendors/${safeUrlPathSegment(params.vendor_id, 'vendor_id')}/contacts?${query}`
    },
    method: 'GET',
    headers: (params) => buildRampHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data = await parseRampResponse(response)
    if (!Array.isArray(data.data)) throw new Error('Ramp returned an invalid list response')
    if (data.data.length > 100) throw new Error('Ramp returned more than 100 results in one page')
    return {
      success: true,
      output: { vendorContacts: data.data.map(projectVendorContact), ...getRampPagination(data) },
    }
  },
  outputs: {
    vendorContacts: {
      type: 'array',
      description: 'One page of vendor contacts',
      items: { type: 'object', properties: RAMP_VENDOR_CONTACT_PROPERTIES },
    },
    nextCursor: {
      type: 'string',
      description: 'Pass this cursor as start to fetch the next page',
      nullable: true,
    },
    nextPageUrl: {
      type: 'string',
      description: 'Ramp URL for the next page, or null on the last page',
      nullable: true,
    },
  },
}
