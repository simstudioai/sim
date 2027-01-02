import type {
  ExpensifyUpdatePolicyParams,
  ExpensifyUpdatePolicyResponse,
} from '@/tools/expensify/types'
import {
  EXPENSIFY_AUTH_PARAMS,
  EXPENSIFY_ERROR_EXTRACTOR,
  EXPENSIFY_OAUTH,
  expensifyObjectArray,
  expensifyRequest,
  optionalExpensifyText,
  readExpensifyReply,
} from '@/tools/expensify/utils'
import { splitList } from '@/tools/shared/list'
import type { ToolConfig } from '@/tools/types'

/** How a list replaces the policy's: `merge` keeps the others, `replace` removes them. */
function listAction(value: unknown, label: string): 'merge' | 'replace' {
  const action = optionalExpensifyText(value)?.toLowerCase() ?? 'merge'
  if (action !== 'merge' && action !== 'replace') {
    throw new Error(`${label} action must be merge or replace`)
  }
  return action
}

/** The policy IDs a call updates, from the request it was made with. */
function policyIdsOf(params: ExpensifyUpdatePolicyParams): string[] {
  const ids = splitList(params.policyIds)
  if (ids.length === 0) throw new Error('Policy ID is required')
  return ids
}

/** https://integrations.expensify.com/Integration-Server/doc/#policy-updater */
export const expensifyUpdatePolicyTool: ToolConfig<
  ExpensifyUpdatePolicyParams,
  ExpensifyUpdatePolicyResponse
> = {
  id: 'expensify_update_policy',
  name: 'Expensify Update Policy',
  description:
    'Add, update, or replace the categories, tags, and report fields of one or more Expensify policies. Needs policy admin access.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: EXPENSIFY_ERROR_EXTRACTOR,
  oauth: EXPENSIFY_OAUTH,
  params: {
    ...EXPENSIFY_AUTH_PARAMS,
    policyIds: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Policy ID, or several separated by commas to update them all the same way',
    },
    categoriesAction: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'merge (default) keeps the policy’s other categories and adds or updates these; replace removes every category not listed',
    },
    categories: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON array of categories. Each needs name and enabled, and may set glCode, payrollCode, areCommentsRequired, commentHint, and maxExpenseAmount (in cents)',
    },
    tags: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON array of tag levels that replaces the policy’s tags. Each level has name, optional setRequired, and tags: an array of { name, enabled, glCode }. Use one level for a single tag list',
    },
    reportFieldsAction: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'merge (default) keeps the policy’s other report fields and adds or updates these; replace removes every report field not listed',
    },
    reportFields: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON array of report fields. Each needs name and type (text, dropdown, or date), and may set defaultValue; a dropdown also needs values, all strings or all objects with name and optional enabled and externalID',
    },
  },
  request: expensifyRequest((params) => {
    const ids = policyIdsOf(params)
    const categories = expensifyObjectArray(params.categories, 'Categories', { required: false })
    const tags = expensifyObjectArray(params.tags, 'Tags', { required: false })
    const reportFields = expensifyObjectArray(params.reportFields, 'Report fields', {
      required: false,
    })
    if (!categories && !tags && !reportFields) {
      throw new Error('Give categories, tags, or report fields to update')
    }
    return {
      job: {
        type: 'update',
        inputSettings: {
          type: 'policy',
          ...(ids.length === 1 ? { policyID: ids[0] } : { policyIDList: ids }),
        },
        ...(categories
          ? {
              categories: {
                action: listAction(params.categoriesAction, 'Categories'),
                data: categories,
              },
            }
          : {}),
        ...(tags ? { tags: { source: 'inline', data: tags } } : {}),
        ...(reportFields
          ? {
              reportFields: {
                action: listAction(params.reportFieldsAction, 'Report fields'),
                data: reportFields,
              },
            }
          : {}),
      },
    }
  }),
  transformResponse: async (response, params) => {
    await readExpensifyReply(response)
    return {
      success: true,
      output: { policyIds: params ? policyIdsOf(params) : [] },
    }
  },
  outputs: {
    policyIds: {
      type: 'array',
      description: 'IDs of the policies updated',
      items: { type: 'string' },
    },
  },
}
