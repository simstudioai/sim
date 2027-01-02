import type { SapConcurResponse, UploadExchangeRatesParams } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const uploadExchangeRatesTool: InternalToolConfig<
  UploadExchangeRatesParams,
  SapConcurResponse
> = {
  id: 'sap_concur_upload_exchange_rates',
  name: 'SAP Concur Upload Exchange Rates',
  description:
    'Bulk upload up to 100 custom exchange rates (POST /exchangerate/v4/rates). Body contains a currency_sets array, each with from_crn_code, to_crn_code, start_date (YYYY-MM-DD), and rate.',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Bulk upload body: { currency_sets: [{ from_crn_code, to_crn_code, start_date: "YYYY-MM-DD", rate }] }. All four fields are required on every entry; from/to are ISO 4217 codes. Maximum 100 entries per request.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/exchangerate/v4/rates`,
      method: 'POST',
      body: params.body,
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Bulk-upload exchange rate response (Exchange Rate v4)',
      properties: {
        overallStatus: {
          type: 'string',
          description:
            'Overall result of the bulk upload (e.g. Success, Partial Success). A bulk upload can partially succeed',
          optional: true,
        },
        message: {
          type: 'string',
          description: 'Overall message for the bulk upload',
          optional: true,
        },
        currencySets: {
          type: 'array',
          description: 'Per-rate upload results',
          optional: true,
          items: {
            type: 'json',
            properties: {
              from_crn_code: {
                type: 'string',
                description: 'ISO 4217 code of the currency converted from',
                optional: true,
              },
              to_crn_code: {
                type: 'string',
                description: 'ISO 4217 code of the currency converted to',
                optional: true,
              },
              start_date: {
                type: 'string',
                description: 'Date the rate takes effect (YYYY-MM-DD, UTC)',
                optional: true,
              },
              rate: { type: 'number', description: 'Custom exchange rate', optional: true },
              statusCode: {
                type: 'number',
                description: 'HTTP status code for this rate (200 on success)',
                optional: true,
              },
              statusMessage: {
                type: 'string',
                description: 'Result message for this rate',
                optional: true,
              },
            },
          },
        },
      },
    },
  },
}
