import { toStringOrNull } from '@sim/utils/coerce'
import type {
  ExpensifyCreatePolicyParams,
  ExpensifyCreatePolicyResponse,
} from '@/tools/expensify/types'
import {
  EXPENSIFY_AUTH_PARAMS,
  EXPENSIFY_ERROR_EXTRACTOR,
  EXPENSIFY_OAUTH,
  expensifyRequest,
  expensifyText,
  optionalExpensifyText,
  readExpensifyReply,
} from '@/tools/expensify/utils'
import type { ToolConfig } from '@/tools/types'

const PLANS = new Set(['team', 'corporate'])

/** https://integrations.expensify.com/Integration-Server/doc/#policy-creator */
export const expensifyCreatePolicyTool: ToolConfig<
  ExpensifyCreatePolicyParams,
  ExpensifyCreatePolicyResponse
> = {
  id: 'expensify_create_policy',
  name: 'Expensify Create Policy',
  description: 'Create an Expensify policy (workspace) on the team or corporate plan.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: EXPENSIFY_ERROR_EXTRACTOR,
  oauth: EXPENSIFY_OAUTH,
  params: {
    ...EXPENSIFY_AUTH_PARAMS,
    policyName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Name of the new policy',
    },
    plan: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Plan of the policy: team or corporate. Defaults to team',
    },
  },
  request: expensifyRequest((params) => {
    const plan = optionalExpensifyText(params.plan)?.toLowerCase()
    if (plan !== undefined && !PLANS.has(plan)) throw new Error('Plan must be team or corporate')
    return {
      job: {
        type: 'create',
        inputSettings: {
          type: 'policy',
          policyName: expensifyText(params.policyName, 'Policy name'),
          plan,
        },
      },
    }
  }),
  transformResponse: async (response) => {
    const reply = await readExpensifyReply(response)
    const policyId = toStringOrNull(reply.policyID)
    if (!policyId) throw new Error('Expensify returned an unexpected response')
    return {
      success: true,
      output: { policyId, policyName: toStringOrNull(reply.policyName) },
    }
  },
  outputs: {
    policyId: { type: 'string', description: 'ID of the new policy' },
    policyName: { type: 'string', description: 'Name of the new policy', nullable: true },
  },
}
