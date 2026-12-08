import type {
  LinearCustomerRecord,
  LinearUpsertCustomerParams,
  LinearUpsertCustomerResponse,
} from '@/tools/linear/types'
import { CUSTOMER_RECORD_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { definedFields, linearHeaders, linearNumber, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearUpsertCustomerTool: ToolConfig<
  LinearUpsertCustomerParams,
  LinearUpsertCustomerResponse
> = {
  id: 'linear_upsert_customer',
  name: 'Linear Upsert Customer',
  description: 'Update the Linear customer that matches an external ID or domain, or create it',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    externalId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'ID of the customer in another system, used to find the customer. Provide an external ID or domains',
    },
    domains: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Email domains used to find the customer. Replaces the domains of a matching customer; with an external ID, [] removes them',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Customer name. Required when no customer matches',
    },
    logoUrl: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Logo URL',
    },
    ownerId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID of the customer owner',
    },
    revenue: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Annual revenue',
    },
    size: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Organization size',
    },
    statusId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Customer status ID',
    },
    tierId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Customer tier ID',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => {
      const externalId = params.externalId?.trim() || undefined
      const domains = Array.isArray(params.domains) ? params.domains : undefined
      if (!externalId && !domains?.length)
        throw new Error('Provide an external ID or at least one domain to match the customer')
      return {
        query: `
          mutation UpsertCustomer($input: CustomerUpsertInput!) {
            customerUpsert(input: $input) {
              success
              customer {
                id
                name
                domains
                externalIds
                logoUrl
                slugId
                approximateNeedCount
                revenue
                size
                url
                createdAt
                updatedAt
                archivedAt
              }
            }
          }
        `,
        variables: {
          input: definedFields({
            externalId,
            domains,
            name: params.name,
            logoUrl: params.logoUrl,
            ownerId: params.ownerId,
            revenue: linearNumber(params.revenue),
            size: linearNumber(params.size),
            statusId: params.statusId,
            tierId: params.tierId,
          }),
        },
      }
    },
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ customer: LinearCustomerRecord }>(
      response,
      'customerUpsert',
      'Customer upsert was not successful'
    )
    return { success: true, output: { customer: result.customer } }
  },

  outputs: {
    customer: {
      type: 'object',
      description: 'The updated or created customer',
      properties: CUSTOMER_RECORD_OUTPUT_PROPERTIES,
    },
  },
}
