import { toRecord } from '@sim/utils/object'
import { FRESHSALES_ACCOUNT_PROPERTIES } from '@/tools/freshsales/outputs'
import { FRESHSALES_ACCOUNT_PARAMS, freshsalesAccountBody } from '@/tools/freshsales/params'
import type {
  FreshsalesAccountResponse,
  FreshsalesCreateAccountParams,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields, requireParams } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesCreateAccountTool: ToolConfig<
  FreshsalesCreateAccountParams,
  FreshsalesAccountResponse
> = {
  id: 'freshsales_create_account',
  name: 'Freshsales Create Account',
  description: 'Create an account (a company you sell to).',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    ...requireParams(FRESHSALES_ACCOUNT_PARAMS, ['name']),
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) => freshsalesUrl(params.domain, '/sales_accounts'),
    method: 'POST',
    body: (params) => ({ sales_account: freshsalesAccountBody(params) }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { account: mapFreshworksFields(data.sales_account, FRESHSALES_ACCOUNT_PROPERTIES) },
    }
  },
  outputs: {
    account: {
      type: 'object',
      description: 'The new account',
      properties: FRESHSALES_ACCOUNT_PROPERTIES,
    },
  },
}
