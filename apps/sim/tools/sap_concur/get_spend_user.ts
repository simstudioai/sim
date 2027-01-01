import type { GetSpendUserParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  spendUserOutputProperties,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getSpendUserTool: InternalToolConfig<GetSpendUserParams, SapConcurResponse> = {
  id: 'sap_concur_get_spend_user',
  name: 'SAP Concur Get Spend User',
  description:
    'Get the spend settings of one user: reimbursement, ledger, approvers, delegates, roles, and preferences (GET /profile/spend/v4.1/Users/{userId}).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    userUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User UUID (the Identity user id)',
    },
    attributes: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Optional attributes to return, e.g. urn:ietf:params:scim:schemas:extension:spend:2.0:ApproverLimit to also return approver limits for every group',
    },
  },
  operation: {
    input: (params) => {
      const query = buildListQuery({ attributes: params.attributes })
      return {
        ...baseSapConcurInput(params),
        path: `/profile/spend/v4.1/Users/${safeUrlPathSegment(params.userUuid, 'userUuid')}`,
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
      description: 'Spend user resource',
      properties: spendUserOutputProperties,
    },
  },
}
