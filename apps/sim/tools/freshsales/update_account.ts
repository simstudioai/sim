import { toRecord } from '@sim/utils/object'
import { FRESHSALES_ACCOUNT_PROPERTIES } from '@/tools/freshsales/outputs'
import {
  FRESHSALES_ACCOUNT_PARAMS,
  freshsalesAccountBody,
  recordIdParam,
} from '@/tools/freshsales/params'
import type {
  FreshsalesAccountResponse,
  FreshsalesUpdateAccountParams,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields, requireChanges } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesUpdateAccountTool: ToolConfig<
  FreshsalesUpdateAccountParams,
  FreshsalesAccountResponse
> = {
  id: 'freshsales_update_account',
  name: 'Freshsales Update Account',
  description: 'Update an account. Only the fields given change.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    accountId: recordIdParam('ID of the account to update'),
    ...FRESHSALES_ACCOUNT_PARAMS,
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) =>
      freshsalesUrl(
        params.domain,
        `/sales_accounts/${freshsalesId(params.accountId, 'accountId')}`
      ),
    method: 'PUT',
    body: (params) => ({ sales_account: requireChanges(freshsalesAccountBody(params)) }),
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
      description: 'The updated account',
      properties: FRESHSALES_ACCOUNT_PROPERTIES,
    },
  },
}
