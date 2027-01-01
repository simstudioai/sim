import { toRecord } from '@sim/utils/object'
import { FRESHSALES_ACCOUNT_PROPERTIES } from '@/tools/freshsales/outputs'
import {
  FRESHSALES_ACCOUNT_PARAMS,
  FRESHSALES_UPSERT_PARAMS,
  freshsalesAccountBody,
  freshsalesUniqueIdentifier,
} from '@/tools/freshsales/params'
import type {
  FreshsalesUpsertAccountParams,
  FreshsalesUpsertAccountResponse,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesUpsertAccountTool: ToolConfig<
  FreshsalesUpsertAccountParams,
  FreshsalesUpsertAccountResponse
> = {
  id: 'freshsales_upsert_account',
  name: 'Freshsales Upsert Account',
  description:
    'Update the account whose uniqueField matches uniqueValue, or create it when none does. Creating one needs a name: set name, or match on name.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    ...FRESHSALES_UPSERT_PARAMS,
    ...FRESHSALES_ACCOUNT_PARAMS,
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) => freshsalesUrl(params.domain, '/sales_accounts/upsert'),
    method: 'POST',
    body: (params) => {
      const uniqueIdentifier = freshsalesUniqueIdentifier(params)
      const account = freshsalesAccountBody(params)
      // Freshsales needs a name to create the account when nothing matches.
      if (account.name === undefined && uniqueIdentifier.name !== undefined) {
        account.name = uniqueIdentifier.name
      }
      return { unique_identifier: uniqueIdentifier, sales_account: account }
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        account: mapFreshworksFields(data.sales_account, FRESHSALES_ACCOUNT_PROPERTIES),
        created: response.status === 201,
      },
    }
  },
  outputs: {
    account: {
      type: 'object',
      description: 'The created or updated account',
      properties: FRESHSALES_ACCOUNT_PROPERTIES,
    },
    created: {
      type: 'boolean',
      description: 'True when a new account was created, false when one was updated',
    },
  },
}
