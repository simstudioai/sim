import type { InternalToolConfig } from '@/tools/types'
import type { WorkdayListWorkersParams, WorkdayListWorkersResponse } from '@/tools/workday/types'

export const listWorkersTool: InternalToolConfig<
  WorkdayListWorkersParams,
  WorkdayListWorkersResponse
> = {
  id: 'workday_list_workers',
  name: 'List Workday Workers',
  description:
    'List employees and contingent workers, optionally only active ones or only those changed in a time window (from the Workday transaction log), with pagination.',
  version: '1.0.0',
  effect: 'read',

  params: {
    tenantUrl: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Workday instance URL (e.g., https://wd5-impl-services1.workday.com)',
    },
    tenant: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Workday tenant name',
    },
    username: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Integration System User username',
    },
    password: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Integration System User password',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of workers to return, 1-999 (default: 20)',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of records to skip for pagination',
    },
    activeOnly: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Leave out terminated employees and contingent workers whose contracts have ended',
    },
    workerType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Which workers to list: all (default), employees, or contingent',
    },
    changedSince: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only workers with a change entered in Workday at or after this ISO 8601 date-time (UTC when no offset is given)',
    },
    changedThrough: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "End of the changed-since window, ISO 8601 (default and latest: one minute ago). Requires changedSince. When paging with offset, send the first page's changedThrough output on every later page so each page searches the same window",
    },
    includeManagementChain: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Include each worker's supervisory and matrix management chain (managementChainData)",
    },
  },

  operation: {
    input: (params) => params,
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    if (!response.ok) {
      throw new Error(data.error ?? 'Workday API request failed')
    }
    return data
  },

  outputs: {
    workers: {
      type: 'array',
      description: 'Array of worker profiles',
    },
    total: {
      type: 'number',
      description: 'Total number of matching workers',
    },
    changedThrough: {
      type: 'string',
      description:
        'End of the changed-since window that was searched; pass it as changedSince on the next poll',
      optional: true,
    },
  },
}
