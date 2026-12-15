import type { InternalToolConfig } from '@/tools/types'
import type { WorkdayGetWorkerParams, WorkdayGetWorkerResponse } from '@/tools/workday/types'

export const getWorkerTool: InternalToolConfig<WorkdayGetWorkerParams, WorkdayGetWorkerResponse> = {
  id: 'workday_get_worker',
  name: 'Get Workday Worker',
  description:
    'Retrieve a specific worker profile including personal, employment, and organization data.',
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
    workerId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the worker to retrieve (e.g., 21001)',
    },
    workerIdType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Type of workerId: Employee_ID (default), Contingent_Worker_ID, or WID',
    },
    includeManagementChain: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Include the worker's supervisory and matrix management chain (managementChainData)",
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
    worker: {
      type: 'json',
      description:
        'Worker profile with personal, employment, compensation, and organization data, plus managementChainData when requested',
    },
  },
}
