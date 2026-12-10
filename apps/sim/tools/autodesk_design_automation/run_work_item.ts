import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { isPlainRecord } from '@sim/utils/object'
import { DEFAULT_EXECUTION_TIMEOUT_MS } from '@/lib/core/execution-limits'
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
const MAX_POLL_TIME_MS = DEFAULT_EXECUTION_TIMEOUT_MS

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
  if (signature) body.signatures = { activityId: signature }

  const size = new TextEncoder().encode(JSON.stringify(body)).length
  if (size > MAX_WORK_ITEM_BYTES) {
    throw new Error(
      `The WorkItem is ${size} bytes; Design Automation accepts at most ${MAX_WORK_ITEM_BYTES}. Pass large inputs by URL instead of inline values.`
    )
  }
  return body
}

function failureMessage(output: DesignAutomationWorkItemResponse['output']): string {
  const report = output.reportUrl ? ` Report: ${output.reportUrl}` : ''
  return `Design Automation WorkItem ${output.id} ended with status ${output.status}.${report}`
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

  try {
    const region = resolveDesignAutomationRegion(params.region, params.credentialRegion)
    const startedAt = Date.now()
    let attempt = 0
    while (!TERMINAL_WORK_ITEM_STATUSES.has(output.status)) {
      if (Date.now() - startedAt >= MAX_POLL_TIME_MS) {
        logger.warn('Design Automation WorkItem did not finish within the polling window', {
          workItemId: output.id,
          status: output.status,
        })
        return {
          ...result,
          output,
          success: false,
          error: `WorkItem ${output.id} did not finish within ${MAX_POLL_TIME_MS / 1000}s (last status: ${output.status}). It keeps running: use Get WorkItem Status to check on it.`,
        }
      }
      attempt += 1
      await interruptibleSleep(
        Math.min(POLL_INITIAL_INTERVAL_MS * attempt, POLL_MAX_INTERVAL_MS),
        signal
      )
      signal?.throwIfAborted()

      const polled = (await executeTool('autodesk_design_automation_get_work_item', {
        accessToken: params.accessToken,
        region,
        workItemId: output.id,
      })) as DesignAutomationWorkItemResponse
      if (!polled.success) {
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
    'Run a Design Automation Activity as a WorkItem (billable: consumes Autodesk Flex tokens for processing time). Inputs and outputs are passed as URL arguments: get signed URLs from the Autodesk Object Storage signed URL operation or any HTTPS storage. Waits for the WorkItem to finish by default.',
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
        'JSON object keyed by Activity parameter name. Each value is a string, {"value": "..."} for read parameters, or {"url": "https://...", "verb": "get" | "put" | "post" | "patch", "headers": {...}, "localName": "...", "pathInZip": "...", "optional": true} for files (signed URL, data: URL, or OSS URN). The special keys onComplete and onProgress take {"verb": "post", "url": "..."} callbacks. The whole WorkItem must stay under 64 KB',
    },
    limitProcessingTimeSec: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Maximum processing time in seconds, including downloads and uploads. Engine defaults: AutoCAD 100, Fusion 900, Inventor 900, 3ds Max 3600, Revit 10800',
    },
    activitySignature: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description:
        "Digital signature of the Activity ID, required when running with a user (3-legged) connection; generate it with the app's private key using the Autodesk Design Automation signer",
    },
    waitForCompletion: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      default: true,
      description:
        'Wait until the WorkItem finishes and return its final status and report URL. When false, return as soon as it is queued',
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
