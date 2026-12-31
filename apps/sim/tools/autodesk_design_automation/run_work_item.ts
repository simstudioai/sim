import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { isPlainRecord } from '@sim/utils/object'
import {
  DEFAULT_EXECUTION_TIMEOUT_MS,
  getRemainingExecutionMs,
  isTimeoutAbortReason,
} from '@/lib/core/execution-limits'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import type {
  DesignAutomationRunWorkItemParams,
  DesignAutomationWorkItemResponse,
} from '@/tools/autodesk_design_automation/types'
import {
  AUTODESK_DESIGN_AUTOMATION_OAUTH,
  DESIGN_AUTOMATION_AUTH_PARAMS,
  designAutomationHeaders,
  designAutomationUrl,
  mapWorkItemStatus,
  requireFullyQualifiedId,
  resolveDesignAutomationRegion,
  TERMINAL_WORK_ITEM_STATUSES,
  WORK_ITEM_OUTPUTS,
} from '@/tools/autodesk_design_automation/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const logger = createLogger('AutodeskDesignAutomationRunWorkItem')

/** Design Automation rejects a WorkItem body over 64 KB with 413. */
const MAX_WORK_ITEM_BYTES = 64 * 1024

/** The largest `limitProcessingTimeSec` any engine accepts (Inventor and Revit). */
const MAX_PROCESSING_TIME_SEC = 43_200

/**
 * Status checks are limited to 150 per minute per app, shared by every run of that app, so
 * polling starts at 5 s and backs off to one check every 15 s.
 */
const POLL_INITIAL_INTERVAL_MS = 5_000
const POLL_MAX_INTERVAL_MS = 15_000

/**
 * Time kept back from the run's own deadline so the last status check and the timeout result
 * finish before the run is stopped.
 */
const POLL_DEADLINE_RESERVE_MS = 30_000

const CANCEL_TIMEOUT_MS = 10_000

/** User connections report these credential types; app-only credentials report service_account. */
const USER_CREDENTIAL_TYPES = new Set(['oauth', 'managed_oauth'])

/**
 * How long to wait for the WorkItem: the run's remaining time less a reserve, or the default
 * execution timeout when the run's deadline is unknown.
 */
function pollBudgetMs(signal?: AbortSignal): number {
  const remaining = getRemainingExecutionMs(signal)
  if (remaining === undefined) return DEFAULT_EXECUTION_TIMEOUT_MS
  return Math.max(0, remaining - POLL_DEADLINE_RESERVE_MS)
}

function parseArguments(value: DesignAutomationRunWorkItemParams['arguments']) {
  if (value === undefined || value === null || value === '') return undefined
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Error('Arguments must be a JSON object keyed by Activity parameter name')
    }
  }
  if (!isPlainRecord(parsed)) {
    throw new Error('Arguments must be a JSON object keyed by Activity parameter name')
  }
  for (const [name, argument] of Object.entries(parsed)) {
    if (typeof argument !== 'string' && !isPlainRecord(argument)) {
      throw new Error(
        `Argument "${name}" must be a string or an object such as {"url": "https://..."} or {"value": "..."}`
      )
    }
  }
  return parsed
}

function parseProcessingTime(value: DesignAutomationRunWorkItemParams['limitProcessingTimeSec']) {
  if (value === undefined || value === null || value === '') return undefined
  const seconds = Number(value)
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_PROCESSING_TIME_SEC) {
    throw new Error(
      `Processing time limit must be a whole number of seconds from 1 to ${MAX_PROCESSING_TIME_SEC}`
    )
  }
  return seconds
}

/** The POST workitems body: activityId, arguments, processing limit, and the 3-legged signature. */
function buildWorkItemBody(params: DesignAutomationRunWorkItemParams): Record<string, unknown> {
  const activityId = requireFullyQualifiedId(params.activityId, 'Activity ID')
  if (activityId.endsWith('+$LATEST')) {
    throw new Error('The $LATEST alias cannot run a WorkItem: use a named alias such as +prod')
  }

  const body: Record<string, unknown> = { activityId }
  const workItemArguments = parseArguments(params.arguments)
  if (workItemArguments) body.arguments = workItemArguments
  const limitProcessingTimeSec = parseProcessingTime(params.limitProcessingTimeSec)
  if (limitProcessingTimeSec !== undefined) body.limitProcessingTimeSec = limitProcessingTimeSec
  const signature = params.activitySignature?.trim()
  if (signature) {
    body.signatures = { activityId: signature }
  } else if (
    typeof params.credentialType === 'string' &&
    USER_CREDENTIAL_TYPES.has(params.credentialType)
  ) {
    throw new Error(
      "Activity Signature is required for a user connection: sign the Activity ID with the app's private key, or use an app-only credential"
    )
  }

  const size = new TextEncoder().encode(JSON.stringify(body)).length
  if (size > MAX_WORK_ITEM_BYTES) {
    throw new Error(
      `The WorkItem is ${size} bytes; Design Automation accepts at most ${MAX_WORK_ITEM_BYTES}. Pass large inputs by URL instead of inline values.`
    )
  }
  return body
}

function failureMessage(output: DesignAutomationWorkItemResponse['output']): string {
  const report = output.reportUrl ? ' See reportUrl in the output for the WorkItem report.' : ''
  return `Design Automation WorkItem ${output.id} ended with status ${output.status}.${report}`
}

/**
 * Best-effort DELETE of a WorkItem whose run was stopped, so it stops consuming Flex tokens. A
 * queued WorkItem is removed; a running one may or may not be interrupted. Sent with its own
 * timeout because the run's signal has already fired. It calls the API directly rather than the
 * Cancel WorkItem tool: `postProcess`'s `executeTool` takes no signal, and a nested call would
 * inherit the run's aborted one. So the DELETE skips the run's side-effect policy and tool logs;
 * under a policy that stubs writes the submit is stubbed too, so there is no real WorkItem to hit.
 */
async function cancelAbandonedWorkItem(
  params: DesignAutomationRunWorkItemParams,
  region: string,
  workItemId: string
): Promise<void> {
  try {
    const response = await outboundFetch(
      designAutomationUrl(`/workitems/${safeUrlPathSegment(workItemId, 'WorkItem ID')}`),
      {
        method: 'DELETE',
        headers: designAutomationHeaders({ accessToken: params.accessToken, region }),
        signal: AbortSignal.timeout(CANCEL_TIMEOUT_MS),
      }
    )
    await response.body?.cancel()
    if (!response.ok) {
      logger.warn('Design Automation did not cancel the stopped WorkItem', {
        workItemId,
        status: response.status,
      })
    }
  } catch (error) {
    logger.warn('Failed to cancel the stopped Design Automation WorkItem', {
      workItemId,
      error: getErrorMessage(error),
    })
  }
}

/** The run was stopped by the user, not by its own timeout. */
function stoppedByUser(signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) && !isTimeoutAbortReason(signal?.reason)
}

/**
 * Polls Get WorkItem Status until the WorkItem reaches a terminal status, unless the caller asked
 * to return right after submitting. Follow-up calls go to the region the WorkItem was sent to.
 */
async function waitForWorkItem(
  result: DesignAutomationWorkItemResponse,
  params: DesignAutomationRunWorkItemParams,
  executeTool: (toolId: string, params: Record<string, unknown>) => Promise<ToolResponse>,
  context?: { signal?: AbortSignal }
): Promise<DesignAutomationWorkItemResponse> {
  if (!result.success || params.waitForCompletion === false) return result

  const signal = context?.signal
  let output = result.output
  if (!output.id) {
    return { ...result, success: false, error: 'Design Automation did not return a WorkItem ID' }
  }

  let region: string | undefined
  try {
    region = resolveDesignAutomationRegion(params.region, params.credentialRegion)
    const budgetMs = pollBudgetMs(signal)
    const deadline = Date.now() + budgetMs
    let attempt = 0
    while (!TERMINAL_WORK_ITEM_STATUSES.has(output.status)) {
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0 && attempt > 0) {
        logger.warn('Design Automation WorkItem did not finish within the polling window', {
          workItemId: output.id,
          status: output.status,
        })
        return {
          ...result,
          output,
          success: false,
          error:
            budgetMs === 0
              ? `WorkItem ${output.id} had not finished (status: ${output.status}) and this run had no time left to wait. It keeps running: use Get WorkItem Status to check on it.`
              : `WorkItem ${output.id} did not finish within ${Math.round(budgetMs / 1000)}s, the time this run had left (last status: ${output.status}). It keeps running: use Get WorkItem Status to check on it.`,
        }
      }
      attempt += 1
      await interruptibleSleep(
        Math.max(
          0,
          Math.min(POLL_INITIAL_INTERVAL_MS * attempt, POLL_MAX_INTERVAL_MS, remainingMs)
        ),
        signal
      )
      signal?.throwIfAborted()

      const polled = (await executeTool('autodesk_design_automation_get_work_item', {
        accessToken: params.accessToken,
        region,
        workItemId: output.id,
      })) as DesignAutomationWorkItemResponse
      if (!polled.success) {
        if (stoppedByUser(signal)) await cancelAbandonedWorkItem(params, region, output.id)
        return {
          ...result,
          output,
          success: false,
          error: polled.error ?? `Failed to check the status of WorkItem ${output.id}`,
        }
      }
      output = polled.output
    }
  } catch (error) {
    if (stoppedByUser(signal) && region) {
      await cancelAbandonedWorkItem(params, region, output.id)
    }
    return {
      ...result,
      output,
      success: false,
      error: getErrorMessage(error, `Failed to check the status of WorkItem ${output.id}`),
    }
  }

  if (output.status !== 'success') {
    return { ...result, output, success: false, error: failureMessage(output) }
  }
  return { ...result, output }
}

export const autodeskDesignAutomationRunWorkItemTool: ToolConfig<
  DesignAutomationRunWorkItemParams,
  DesignAutomationWorkItemResponse
> = {
  id: 'autodesk_design_automation_run_work_item',
  name: 'Autodesk Design Automation Run WorkItem',
  description:
    'Run a Design Automation Activity as a WorkItem (billable: consumes Autodesk Flex tokens for processing time). Inputs and outputs are passed as URL arguments: get signed URLs from the Autodesk Object Storage signed URL operation (set a long enough expiry, up to 60 minutes) or any HTTPS storage. Waits for the WorkItem to finish by default.',
  version: '1.0.0',
  effect: 'write',
  oauth: AUTODESK_DESIGN_AUTOMATION_OAUTH,
  params: {
    ...DESIGN_AUTOMATION_AUTH_PARAMS,
    activityId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Fully qualified Activity ID with a named alias (owner.name+alias), e.g. AutoCAD.PlotToPDF+prod. $LATEST is not accepted',
    },
    arguments: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON object keyed by Activity parameter name. Each value is a string, {"value": "..."} for read parameters, or {"url": "https://...", "verb": "get" | "put" | "post" | "patch", "headers": {...}, "localName": "...", "pathInZip": "...", "optional": true} for files (signed URL, data: URL, or OSS URN). The special keys onComplete and onProgress take {"verb": "post", "url": "..."} callbacks. Signed URLs must stay valid until the WorkItem finishes (queue time plus processing): Object Storage signed URLs expire after 2 minutes unless Minutes Expiration is set, up to 60. The whole WorkItem must stay under 64 KB',
    },
    limitProcessingTimeSec: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Maximum processing time in seconds, including downloads and uploads. Engine defaults: AutoCAD 100, Fusion 900, Inventor 900, 3ds Max 3600, Revit 10800. Engine maximums: AutoCAD 3600, Fusion 3600, 3ds Max 36000, Inventor 43200, Revit 43200',
    },
    activitySignature: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description:
        "Digital signature of the Activity ID, required when running with a user (3-legged) connection (the run fails before submitting without it); generate it with the app's private key using the Autodesk Design Automation signer",
    },
    waitForCompletion: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      default: true,
      description:
        "Wait until the WorkItem finishes and return its final status and report URL. Waiting stops when the workflow run is about to time out (after 5 minutes when the run's limit is unknown) and the WorkItem keeps running; stopping the run cancels the WorkItem. For long Revit, Inventor, or 3ds Max jobs, set false to return as soon as it is queued and check later with Get WorkItem Status",
    },
  },
  request: {
    url: () => designAutomationUrl('/workitems'),
    method: 'POST',
    headers: (params) => designAutomationHeaders(params, 'application/json'),
    body: (params) => buildWorkItemBody(params),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  transformResponse: async (response) => ({
    success: true,
    output: mapWorkItemStatus(await response.json()),
  }),
  postProcess: waitForWorkItem,
  outputs: WORK_ITEM_OUTPUTS,
}
