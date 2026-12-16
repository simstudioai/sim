import type {
  LinearDeleteCustomerRequestParams,
  LinearDeleteCustomerRequestResponse,
} from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearDeleteCustomerRequestTool: ToolConfig<
  LinearDeleteCustomerRequestParams,
  LinearDeleteCustomerRequestResponse
> = {
  id: 'linear_delete_customer_request',
  name: 'Linear Delete Customer Request',
  description:
    'Permanently delete a customer request in Linear. The linked issue or project is kept.',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    customerNeedId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Customer request ID to delete',
    },
    keepAttachment: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Keep the source attachment of the request on its issue or project (default: false)',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation DeleteCustomerRequest($id: String!, $keepAttachment: Boolean) {
            customerNeedDelete(id: $id, keepAttachment: $keepAttachment) { success }
          }
        `,
      variables: {
        id: params.customerNeedId.trim(),
        keepAttachment: params.keepAttachment ?? undefined,
      },
    }),
  },

  transformResponse: async (response, params) => {
    const result = await readLinearField<{ success: boolean }>(
      response,
      'customerNeedDelete',
      'Customer request deletion was not successful'
    )
    return {
      success: true,
      output: { success: result.success, customerNeedId: params?.customerNeedId.trim() ?? '' },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    customerNeedId: { type: 'string', description: 'ID of the deleted customer request' },
  },
}
