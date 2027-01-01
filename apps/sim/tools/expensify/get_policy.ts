import { isRecordLike, toRecord, toRecordOrNull } from '@sim/utils/object'
import type { ExpensifyGetPolicyParams, ExpensifyGetPolicyResponse } from '@/tools/expensify/types'
import {
  EXPENSIFY_AUTH_PARAMS,
  EXPENSIFY_ERROR_EXTRACTOR,
  EXPENSIFY_OAUTH,
  expensifyRecords,
  expensifyRequest,
  optionalExpensifyText,
  readExpensifyReply,
} from '@/tools/expensify/utils'
import { splitList } from '@/tools/shared/list'
import type { ToolConfig } from '@/tools/types'

const POLICY_FIELDS = ['categories', 'reportFields', 'tags', 'tax', 'employees'] as const

/** The policy fields to read: the ones named, or all of them when none are. */
function policyFields(value: unknown): string[] {
  const fields = splitList(value)
  if (fields.length === 0) return [...POLICY_FIELDS]
  const unknown = fields.filter((field) => !(POLICY_FIELDS as readonly string[]).includes(field))
  if (unknown.length > 0) {
    throw new Error(`Fields must be any of ${POLICY_FIELDS.join(', ')}; got ${unknown.join(', ')}`)
  }
  return fields
}

/** A list a policy reply carries, or `null` when it was not requested. */
function recordsOrNull(value: unknown): Record<string, unknown>[] | null {
  return Array.isArray(value) ? expensifyRecords(value) : null
}

/** https://integrations.expensify.com/Integration-Server/doc/#policy-getter */
export const expensifyGetPolicyTool: ToolConfig<
  ExpensifyGetPolicyParams,
  ExpensifyGetPolicyResponse
> = {
  id: 'expensify_get_policy',
  name: 'Expensify Get Policy',
  description:
    'Get the categories, tags, report fields, tax rates, and members of one or more Expensify policies.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: EXPENSIFY_ERROR_EXTRACTOR,
  oauth: EXPENSIFY_OAUTH,
  params: {
    ...EXPENSIFY_AUTH_PARAMS,
    policyIds: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Policy ID, or several separated by commas',
    },
    fields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated policy fields to return: categories, reportFields, tags, tax, employees. Defaults to all of them',
    },
    userEmail: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Read the policies as this user instead; requires third-party access to their account or domain',
    },
  },
  request: expensifyRequest(
    (params) => {
      const policyIDList = splitList(params.policyIds)
      if (policyIDList.length === 0) throw new Error('Policy ID is required')
      const userEmail = optionalExpensifyText(params.userEmail)
      return {
        job: {
          type: 'get',
          inputSettings: {
            type: 'policy',
            fields: policyFields(params.fields),
            policyIDList,
            userEmail,
          },
        },
      }
    },
    { retry: true }
  ),
  transformResponse: async (response) => {
    const reply = await readExpensifyReply(response)
    const policyInfo = toRecord(reply.policyInfo)
    return {
      success: true,
      output: {
        policyDetails: Object.entries(policyInfo)
          .filter((entry): entry is [string, Record<string, unknown>] => isRecordLike(entry[1]))
          .map(([policyId, policy]) => ({
            policyId,
            categories: recordsOrNull(policy.categories),
            tags: recordsOrNull(policy.tags),
            reportFields: recordsOrNull(policy.reportFields),
            tax: toRecordOrNull(policy.tax),
            employees: recordsOrNull(policy.employees),
          })),
      },
    }
  },
  outputs: {
    policyDetails: {
      type: 'array',
      description: 'One entry per requested policy',
      items: {
        type: 'object',
        properties: {
          policyId: { type: 'string', description: 'Policy ID' },
          categories: {
            type: 'array',
            description: 'Categories, when requested',
            nullable: true,
            items: {
              type: 'object',
              open: true,
              properties: {
                name: { type: 'string', description: 'Category name' },
                enabled: { type: 'boolean', description: 'Whether the category is enabled' },
                areCommentsRequired: {
                  type: 'boolean',
                  description: 'Whether expenses in the category need a comment',
                  optional: true,
                },
              },
            },
          },
          tags: {
            type: 'array',
            description:
              'Tags (name, enabled, glCode), or tag levels (name, tags) on a multi-level policy, when requested',
            nullable: true,
            items: { type: 'object', open: true },
          },
          reportFields: {
            type: 'array',
            description: 'Report fields, when requested',
            nullable: true,
            items: {
              type: 'object',
              open: true,
              properties: {
                name: { type: 'string', description: 'Report field name' },
                type: { type: 'string', description: 'Field type, such as dropdown or formula' },
                values: { type: 'array', description: 'Dropdown values' },
              },
            },
          },
          tax: {
            type: 'object',
            description: 'Tax settings, when requested; empty when the policy has none',
            nullable: true,
            open: true,
            properties: {
              name: { type: 'string', description: 'Tax name', optional: true },
              default: { type: 'string', description: 'Default tax rate ID', optional: true },
              rates: {
                type: 'array',
                description: 'Tax rates (rate, name, rateID)',
                optional: true,
              },
            },
          },
          employees: {
            type: 'array',
            description: 'Members, with employeeID and custom fields when set, when requested',
            nullable: true,
            items: {
              type: 'object',
              open: true,
              properties: {
                email: { type: 'string', description: 'Member email' },
                role: { type: 'string', description: 'Member role, such as admin or user' },
                submitsTo: { type: 'string', description: 'Email the member submits reports to' },
              },
            },
          },
        },
      },
    },
  },
}
