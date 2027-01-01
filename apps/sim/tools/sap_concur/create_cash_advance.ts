import type { CreateCashAdvanceParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const createCashAdvanceTool: InternalToolConfig<CreateCashAdvanceParams, SapConcurResponse> =
  {
    id: 'sap_concur_create_cash_advance',
    name: 'SAP Concur Create Cash Advance',
    description: 'Create a cash advance (POST /cashadvance/v4.1/cashadvances).',
    version: '1.0.0',
    effect: 'write',
    params: {
      ...SAP_CONCUR_AUTH_PARAMS,
      body: {
        type: 'json',
        required: true,
        visibility: 'user-or-llm',
        description:
          'Cash advance payload. Required: amountRequested ({ currency: 3-letter ISO 4217 code, amount: string }), name (max 40 characters), and userId (Concur user UUID). Optional: accountCode (max 48 characters; read from the employee profile when omitted), comment and purpose (max 2000 characters each). The docs spell the user field userId in the example and userID in the schema table; if a request is rejected with a 400, retry with the other spelling.',
      },
    },
    operation: {
      input: (params) => ({
        ...baseSapConcurInput(params),
        path: `/cashadvance/v4.1/cashadvances`,
        method: 'POST',
        body: params.body,
      }),
    },
    transformResponse: transformSapConcurResponse,
    outputs: {
      status: { type: 'number', description: 'HTTP status code returned by Concur' },
      data: {
        type: 'json',
        description: 'Created cash advance payload',
        properties: {
          cashAdvanceId: {
            type: 'string',
            description: 'Unique identifier of the created cash advance',
            optional: true,
          },
        },
      },
    },
  }
