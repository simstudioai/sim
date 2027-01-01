import { filterUndefined, toRecord } from '@sim/utils/object'
import type {
  PowerBIRefreshDatasetParams,
  PowerBIRefreshDatasetResponse,
  PowerBIRefreshObject,
} from '@/tools/powerbi/types'
import {
  POWERBI_ACCESS_TOKEN_PARAM,
  POWERBI_DATASET_ID_PARAM,
  POWERBI_GROUP_ID_PARAM,
  powerBIEnum,
  powerBIHeaders,
  powerBIInteger,
  powerBIUrl,
} from '@/tools/powerbi/utils'
import { parseJsonParam } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

const NOTIFY_OPTIONS = ['NoNotification', 'MailOnFailure', 'MailOnCompletion']
const REFRESH_TYPES = ['Full', 'ClearValues', 'Calculate', 'DataOnly', 'Automatic', 'Defragment']
const COMMIT_MODES = ['Transactional', 'PartialBatch']
const TIMEOUT_PATTERN = /^([0-1]?[0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]$/

/**
 * Reads the tables and partitions to refresh, or undefined when none were given. An empty list or a
 * blank or null partition is refused rather than dropped, since dropping it widens the refresh to
 * the whole model or table.
 */
function refreshObjects(
  value: PowerBIRefreshDatasetParams['objects']
): PowerBIRefreshObject[] | undefined {
  const parsed = parseJsonParam(value, 'objects')
  if (parsed === undefined) return undefined
  if (!Array.isArray(parsed)) throw new Error('objects must be an array of tables and partitions')
  if (parsed.length === 0) {
    throw new Error('objects must list at least one table; leave it out to refresh the whole model')
  }
  return parsed.map((entry: unknown) => {
    const { table, partition } = toRecord(entry)
    const tableName = typeof table === 'string' ? table.trim() : ''
    if (!tableName) throw new Error('Each refresh object needs a table name')
    if (partition === undefined) return { table: tableName }
    const partitionName = typeof partition === 'string' ? partition.trim() : ''
    if (!partitionName) {
      throw new Error(
        'A refresh object partition must be a partition name; leave it out to refresh the whole table'
      )
    }
    return { table: tableName, partition: partitionName }
  })
}

/**
 * Builds the refresh body. Any enhanced-refresh option makes it an enhanced refresh, for which
 * Power BI requires notifyOption to be left out; otherwise it is a standard refresh.
 */
function refreshBody(params: PowerBIRefreshDatasetParams): Record<string, unknown> {
  const objects = refreshObjects(params.objects)
  const timeout = params.timeout?.trim()
  if (timeout && !TIMEOUT_PATTERN.test(timeout)) {
    throw new Error('timeout must be hh:mm:ss, for example 02:00:00')
  }
  const commitMode = powerBIEnum(params.commitMode, COMMIT_MODES, 'commitMode')
  const requestedPolicy =
    typeof params.applyRefreshPolicy === 'boolean' ? params.applyRefreshPolicy : undefined
  // Power BI defaults applyRefreshPolicy to true, which PartialBatch does not support.
  if (commitMode === 'PartialBatch' && requestedPolicy === true) {
    throw new Error('applyRefreshPolicy must be false with the PartialBatch commit mode')
  }
  const enhanced = {
    type: powerBIEnum(params.type, REFRESH_TYPES, 'type'),
    commitMode,
    maxParallelism: powerBIInteger(params.maxParallelism, 'maxParallelism', 1),
    retryCount: powerBIInteger(params.retryCount, 'retryCount', 0),
    objects,
    applyRefreshPolicy: commitMode === 'PartialBatch' ? false : requestedPolicy,
    effectiveDate: params.effectiveDate?.trim() || undefined,
    timeout: timeout || undefined,
  }
  const enhancedBody = filterUndefined(enhanced)
  const notifyOption = params.notifyOption ?? 'NoNotification'
  if (!NOTIFY_OPTIONS.includes(notifyOption)) {
    throw new Error('notifyOption must be NoNotification, MailOnFailure, or MailOnCompletion')
  }
  if (Object.keys(enhancedBody).length === 0) return { notifyOption }
  if (notifyOption !== 'NoNotification') {
    throw new Error(
      'Email notifications are not available for an enhanced refresh; set notifications to No Notification or clear the enhanced refresh options'
    )
  }
  return enhancedBody
}

export const powerbiRefreshDatasetTool: ToolConfig<
  PowerBIRefreshDatasetParams,
  PowerBIRefreshDatasetResponse
> = {
  id: 'powerbi_refresh_dataset',
  name: 'Power BI Refresh Semantic Model',
  description:
    'Request an asynchronous semantic model refresh and return acceptance immediately. Acceptance does not mean completion; use Get Refresh History or, for an enhanced refresh, Get Refresh Details to inspect status. Setting any enhanced option (type, commit mode, tables, parallelism, retries, timeout, refresh policy, effective date) starts an enhanced refresh, which needs Premium, Premium Per User, or Embedded capacity. Shared capacity allows eight refresh requests per day, including scheduled refreshes, and only one refresh can run at a time per model.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: 'nested-error-object',
  oauth: { required: true, provider: 'microsoft-powerbi' },
  params: {
    accessToken: POWERBI_ACCESS_TOKEN_PARAM,
    groupId: POWERBI_GROUP_ID_PARAM,
    datasetId: POWERBI_DATASET_ID_PARAM,
    notifyOption: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      default: 'NoNotification',
      description:
        'NoNotification, MailOnFailure, or MailOnCompletion; defaults to NoNotification. Must be NoNotification for an enhanced refresh or an app credential',
    },
    type: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Enhanced refresh processing type: Full, ClearValues, Calculate, DataOnly, Automatic, or Defragment; Power BI defaults to Automatic',
    },
    commitMode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Enhanced refresh commit mode: Transactional (default) or PartialBatch, which commits each command separately',
    },
    objects: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Enhanced refresh tables and partitions to process, e.g. [{"table":"Sales"},{"table":"Orders","partition":"Orders-2024"}]; omit to refresh the whole model',
    },
    applyRefreshPolicy: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Whether to apply an incremental refresh policy, when one is defined; Power BI defaults to true. PartialBatch supports only false, which is sent when this is left out',
    },
    effectiveDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Date that overrides the current date when an incremental refresh policy is applied, e.g. 2024-06-30',
    },
    maxParallelism: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum threads that process in parallel; Power BI defaults to 10',
    },
    retryCount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Times to retry before failing; Power BI defaults to 0',
    },
    timeout: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Timeout for each refresh attempt as hh:mm:ss; Power BI defaults to 05:00:00, and a refresh including retries cannot exceed 24 hours',
    },
  },
  request: {
    url: (params) =>
      powerBIUrl(['groups', params.groupId, 'datasets', params.datasetId, 'refreshes']),
    method: 'POST',
    headers: (params) => powerBIHeaders(params.accessToken),
    body: refreshBody,
    retry: { enabled: false },
  },
  transformResponse: async (response) => {
    if (response.status !== 202 && response.status !== 200)
      throw new Error(`Power BI did not accept the refresh request (HTTP ${response.status})`)
    return {
      success: true,
      output: {
        accepted: true,
        requestId: response.headers.get('x-ms-request-id') ?? null,
        location: response.headers.get('location') ?? null,
      },
    }
  },
  outputs: {
    accepted: {
      type: 'boolean',
      description: 'Whether Power BI accepted the refresh request; does not indicate completion',
    },
    requestId: {
      type: 'string',
      nullable: true,
      description:
        'Provider x-ms-request-id header, when supplied; for an enhanced refresh this is the refresh ID that Get Refresh Details and Cancel Refresh take',
    },
    location: {
      type: 'string',
      nullable: true,
      description: 'Provider Location header, when supplied; it ends with the refresh ID',
    },
  },
}
