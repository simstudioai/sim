import type {
  ExpensifyUpdateTagApproversParams,
  ExpensifyUpdateTagApproversResponse,
} from '@/tools/expensify/types'
import {
  EXPENSIFY_AUTH_PARAMS,
  EXPENSIFY_ERROR_EXTRACTOR,
  EXPENSIFY_OAUTH,
  expensifyObjectArray,
  expensifyRequest,
  expensifyText,
  readExpensifyReply,
} from '@/tools/expensify/utils'
import type { ToolConfig } from '@/tools/types'

/** https://integrations.expensify.com/Integration-Server/doc/#tag-approvers-updater */
export const expensifyUpdateTagApproversTool: ToolConfig<
  ExpensifyUpdateTagApproversParams,
  ExpensifyUpdateTagApproversResponse
> = {
  id: 'expensify_update_tag_approvers',
  name: 'Expensify Update Tag Approvers',
  description:
    'Set who approves expenses with each tag on an Expensify policy. Only single-level tag lists are supported, and the account must be a policy admin.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: EXPENSIFY_ERROR_EXTRACTOR,
  oauth: EXPENSIFY_OAUTH,
  params: {
    ...EXPENSIFY_AUTH_PARAMS,
    policyId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the policy',
    },
    tagApprovers: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JSON array of { name, approver }: an existing tag name and the email of the policy member who approves it. An empty approver clears it',
    },
  },
  request: expensifyRequest((params) => ({
    job: {
      type: 'update',
      inputSettings: {
        type: 'tagApprovers',
        policyID: expensifyText(params.policyId, 'Policy ID'),
      },
      tagApprovers: expensifyObjectArray(params.tagApprovers, 'Tag approvers', {
        required: true,
      }),
    },
  })),
  transformResponse: async (response, params) => {
    await readExpensifyReply(response)
    return { success: true, output: { policyId: params?.policyId?.trim() ?? '' } }
  },
  outputs: {
    policyId: { type: 'string', description: 'ID of the policy updated' },
  },
}
