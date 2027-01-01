import { toBooleanFromInput, toStringOrNull } from '@sim/utils/coerce'
import type {
  ExpensifyListPoliciesParams,
  ExpensifyListPoliciesResponse,
} from '@/tools/expensify/types'
import {
  EXPENSIFY_AUTH_PARAMS,
  EXPENSIFY_ERROR_EXTRACTOR,
  EXPENSIFY_OAUTH,
  expensifyRecords,
  expensifyRequest,
  optionalExpensifyText,
  readExpensifyReply,
} from '@/tools/expensify/utils'
import type { ToolConfig } from '@/tools/types'

/** https://integrations.expensify.com/Integration-Server/doc/#policy-list-getter */
export const expensifyListPoliciesTool: ToolConfig<
  ExpensifyListPoliciesParams,
  ExpensifyListPoliciesResponse
> = {
  id: 'expensify_list_policies',
  name: 'Expensify List Policies',
  description:
    'List the Expensify policies (workspaces) the account belongs to, with each one’s type, role, owner, and currency.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: EXPENSIFY_ERROR_EXTRACTOR,
  oauth: EXPENSIFY_OAUTH,
  params: {
    ...EXPENSIFY_AUTH_PARAMS,
    adminOnly: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only return policies the account is an admin of',
    },
    userEmail: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'List the policies of this user instead; requires third-party access to their account or domain',
    },
  },
  request: expensifyRequest(
    (params) => {
      const adminOnly = toBooleanFromInput(params.adminOnly)
      const userEmail = optionalExpensifyText(params.userEmail)
      return {
        job: {
          type: 'get',
          inputSettings: {
            type: 'policyList',
            adminOnly,
            userEmail,
          },
        },
      }
    },
    { retry: true }
  ),
  transformResponse: async (response) => {
    const reply = await readExpensifyReply(response)
    return {
      success: true,
      output: {
        policies: expensifyRecords(reply.policyList).map((policy) => ({
          id: toStringOrNull(policy.id),
          name: toStringOrNull(policy.name),
          type: toStringOrNull(policy.type),
          role: toStringOrNull(policy.role),
          owner: toStringOrNull(policy.owner),
          outputCurrency: toStringOrNull(policy.outputCurrency),
        })),
      },
    }
  },
  outputs: {
    policies: {
      type: 'array',
      description: 'Policies the account belongs to',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Policy ID', nullable: true },
          name: { type: 'string', description: 'Policy name', nullable: true },
          type: {
            type: 'string',
            description: 'Policy type, such as corporate or team',
            nullable: true,
          },
          role: {
            type: 'string',
            description: 'The account’s role on the policy, such as admin, auditor, or user',
            nullable: true,
          },
          owner: { type: 'string', description: 'Email of the policy owner', nullable: true },
          outputCurrency: {
            type: 'string',
            description: 'Default currency of the policy',
            nullable: true,
          },
        },
      },
    },
  },
}
