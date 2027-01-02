import { toBooleanFromInput } from '@sim/utils/coerce'
import { recordIdParam } from '@/tools/freshsales/params'
import type {
  FreshsalesDeleteAccountParams,
  FreshsalesDeletedResponse,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import type { ToolConfig } from '@/tools/types'

export const freshsalesDeleteAccountTool: ToolConfig<
  FreshsalesDeleteAccountParams,
  FreshsalesDeletedResponse
> = {
  id: 'freshsales_delete_account',
  name: 'Freshsales Delete Account',
  description: 'Delete an account, and optionally its contacts and open deals.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    accountId: recordIdParam('ID of the account to delete'),
    deleteAssociatedContactsDeals: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Also delete the contacts and open deals of the account (default false)',
    },
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) =>
      freshsalesUrl(
        params.domain,
        `/sales_accounts/${freshsalesId(params.accountId, 'accountId')}`,
        {
          delete_associated_contacts_deals:
            toBooleanFromInput(params.deleteAssociatedContactsDeals) || undefined,
        }
      ),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { deleted: true, id: freshsalesId(params?.accountId, 'accountId') },
  }),
  outputs: {
    deleted: { type: 'boolean', description: 'True once Freshsales deleted the account' },
    id: { type: 'string', description: 'ID of the deleted account' },
  },
}
