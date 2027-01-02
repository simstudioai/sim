import type { SapConcurResponse, SearchVendorsParams } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import { readJsonObject } from '@/tools/shared/json-param'
import type { InternalToolConfig } from '@/tools/types'

const VENDOR_CUSTOM_FILTER_KEY = /^custom(?:[1-9]|1\d|20)$/

/** Picks the documented `custom1`..`custom20` query filters from an object or JSON string. */
function vendorCustomFilters(value: unknown): Record<string, string | number> {
  const source =
    readJsonObject(value, 'customFilters must be a JSON object such as { "custom1": "ABC" }') ?? {}
  const filters: Record<string, string | number> = {}
  for (const [key, filterValue] of Object.entries(source)) {
    if (!VENDOR_CUSTOM_FILTER_KEY.test(key)) continue
    if (typeof filterValue === 'string' || typeof filterValue === 'number') {
      filters[key] = filterValue
    }
  }
  return filters
}

export const searchVendorsTool: InternalToolConfig<SearchVendorsParams, SapConcurResponse> = {
  id: 'sap_concur_search_vendors',
  name: 'SAP Concur Search Vendors',
  description:
    'Search the Concur Invoice vendor list (GET /api/v3.1/invoice/vendors). With a company token, returns vendors for the whole entity.',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of vendors to return (default 25, max 1000)',
    },
    offset: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Start of the next page. The previous response returns NextPage as a full URI; pass the value of its offset query parameter here',
    },
    sortBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Field to sort by (defaults to vendor name). Only fields on the vendor form can be used',
    },
    sortDirection: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort direction: ascending (default) or descending',
    },
    searchType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'How every search value is matched: exact (default), begins, contains, or ends',
    },
    vendorCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Vendor code to search for',
    },
    vendorName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Vendor name to search for',
    },
    taxID: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Tax ID to search for',
    },
    buyerAccountNumber: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Buyer account number to search for',
    },
    addressCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Address code to search for',
    },
    address1: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Address line 1 to search for',
    },
    address2: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Address line 2 to search for',
    },
    address3: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Address line 3 to search for',
    },
    city: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'City to search for',
    },
    state: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'State to search for',
    },
    postalCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Postal code to search for',
    },
    country: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Country to search for',
    },
    paymentMethodType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Payment method type: ACH, CARD, CHECK, CLIENT, PAYPVD, VCHER, or WIRE',
    },
    approved: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by approval: "true" for approved vendors, "false" for unapproved',
    },
    customFilters: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Vendor custom field search values keyed custom1 to custom20, e.g. { "custom1": "ABC" }. Other keys are ignored',
    },
  },
  operation: {
    input: (params) => {
      const query = buildListQuery({
        limit: params.limit,
        offset: params.offset,
        sortBy: params.sortBy,
        sortDirection: params.sortDirection,
        searchType: params.searchType,
        vendorCode: params.vendorCode,
        vendorName: params.vendorName,
        taxID: params.taxID,
        buyerAccountNumber: params.buyerAccountNumber,
        addressCode: params.addressCode,
        address1: params.address1,
        address2: params.address2,
        address3: params.address3,
        city: params.city,
        state: params.state,
        postalCode: params.postalCode,
        country: params.country,
        paymentMethodType: params.paymentMethodType,
        approved: params.approved,
        ...vendorCustomFilters(params.customFilters),
      })
      return {
        ...baseSapConcurInput(params),
        path: '/api/v3.1/invoice/vendors',
        method: 'GET',
        ...(Object.keys(query).length > 0 ? { query } : {}),
      }
    },
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Vendors collection',
      properties: {
        Items: {
          type: 'array',
          description: 'Vendors on this page. Custom1-Custom20 hold configured vendor form fields',
          optional: true,
          items: {
            type: 'json',
            open: true,
            properties: {
              ID: { type: 'string', description: 'Vendor resource ID', optional: true },
              URI: { type: 'string', description: 'Vendor resource URI', optional: true },
              VendorCode: { type: 'string', description: 'Vendor code', optional: true },
              VendorName: { type: 'string', description: 'Vendor name', optional: true },
              AddressCode: { type: 'string', description: 'Vendor address code', optional: true },
              Address1: { type: 'string', description: 'Address line 1', optional: true },
              Address2: { type: 'string', description: 'Address line 2', optional: true },
              Address3: { type: 'string', description: 'Address line 3', optional: true },
              City: { type: 'string', description: 'City', optional: true },
              State: { type: 'string', description: 'State', optional: true },
              PostalCode: { type: 'string', description: 'Postal code', optional: true },
              Country: { type: 'string', description: 'Country', optional: true },
              CountryCode: { type: 'string', description: 'Country code', optional: true },
              CurrencyCode: { type: 'string', description: 'Vendor currency code', optional: true },
              Approved: { type: 'string', description: 'Vendor approval status', optional: true },
              PaymentMethodType: {
                type: 'string',
                description: 'Preferred payment method type',
                optional: true,
              },
              PaymentTerms: {
                type: 'number',
                description: 'Payment terms in days',
                optional: true,
              },
              DiscountPercentage: {
                type: 'string',
                description: 'Discount percentage',
                optional: true,
              },
              DiscountTermsDays: {
                type: 'string',
                description: 'Discount terms in days',
                optional: true,
              },
              TaxID: { type: 'string', description: 'Vendor tax ID', optional: true },
              ProvincialTaxID: {
                type: 'string',
                description: 'Vendor provincial tax ID',
                optional: true,
              },
              TaxType: { type: 'string', description: 'Vendor tax type', optional: true },
              AccountNumber: {
                type: 'string',
                description: 'Buyer account number',
                optional: true,
              },
              ContactFirstName: {
                type: 'string',
                description: 'Contact first name',
                optional: true,
              },
              ContactLastName: { type: 'string', description: 'Contact last name', optional: true },
              ContactEmail: { type: 'string', description: 'Contact email', optional: true },
              ContactPhoneNumber: {
                type: 'string',
                description: 'Contact phone number',
                optional: true,
              },
              PurchaseOrderContactFirstName: {
                type: 'string',
                description: 'Purchase order contact first name',
                optional: true,
              },
              PurchaseOrderContactLastName: {
                type: 'string',
                description: 'Purchase order contact last name',
                optional: true,
              },
              PurchaseOrderContactEmail: {
                type: 'string',
                description: 'Purchase order contact email',
                optional: true,
              },
              PurchaseOrderContactPhoneNumber: {
                type: 'string',
                description: 'Purchase order contact phone number',
                optional: true,
              },
              DefaultEmployeeID: {
                type: 'string',
                description: 'Default employee ID connected to the vendor',
                optional: true,
              },
              DefaultExpenseTypeName: {
                type: 'string',
                description: 'Default expense type',
                optional: true,
              },
              ShippingMethod: { type: 'string', description: 'Shipping method', optional: true },
              ShippingTerms: { type: 'string', description: 'Shipping terms', optional: true },
              VendorFormName: { type: 'string', description: 'Vendor form name', optional: true },
              AddressImportSyncID: {
                type: 'string',
                description: 'Address import sync ID',
                optional: true,
              },
              IsLineItemVatIncld: {
                type: 'string',
                description: 'Whether line item unit prices include VAT',
                optional: true,
              },
              IsVisibleForContentExtraction: {
                type: 'string',
                description: 'Whether the vendor is available for invoice OCR',
                optional: true,
              },
              VoucherNotes: {
                type: 'string',
                description: 'Notes sent to the vendor with card voucher authorization',
                optional: true,
              },
              StatusList: {
                type: 'array',
                description: 'Status results (Code, Message, RecordNumber, Type)',
                optional: true,
                items: { type: 'json' },
              },
              VendorGroupList: {
                type: 'array',
                description: 'Vendor groups the vendor belongs to, by name',
                optional: true,
                items: { type: 'string' },
              },
              VendorBankList: {
                type: 'array',
                description: 'Active vendor banking records',
                optional: true,
                items: { type: 'json' },
              },
            },
          },
        },
        NextPage: {
          type: 'string',
          description: 'URI of the next page of results, if any',
          optional: true,
        },
        TotalCount: {
          type: 'number',
          description: 'Total number of matching vendors',
          optional: true,
        },
      },
    },
  },
}
