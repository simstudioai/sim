import { toRecord } from '@sim/utils/object'
import { FRESHSALES_ACCOUNT_PROPERTIES } from '@/tools/freshsales/outputs'
import { recordIdParam } from '@/tools/freshsales/params'
import type { FreshsalesAccountIdParams, FreshsalesAccountResponse } from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_READ,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesGetAccountTool: ToolConfig<
  FreshsalesAccountIdParams,
  FreshsalesAccountResponse
> = {
  id: 'freshsales_get_account',
  name: 'Freshsales Get Account',
  description: 'Get an account by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    accountId: recordIdParam('Account ID'),
  },
  request: {
    ...FRESHSALES_READ,
    url: (params) =>
      freshsalesUrl(
        params.domain,
        `/sales_accounts/${freshsalesId(params.accountId, 'accountId')}`
      ),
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
      description: 'The account',
      properties: FRESHSALES_ACCOUNT_PROPERTIES,
    },
  },
}
