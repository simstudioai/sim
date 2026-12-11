import { getErrorMessage } from '@sim/utils/errors'
import { secureFetchWithValidation } from '@/lib/core/security/input-validation.server'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import {
  AutodeskOperationError,
  autodeskJsonRequest,
  readStorageDownload,
} from '@/lib/internal/autodesk-oss/client'
import {
  designAutomationHeaders,
  designAutomationUrl,
  mapWorkItemStatus,
  TERMINAL_WORK_ITEM_STATUSES,
} from '@/tools/autodesk_design_automation/utils'
import { safeUrlPathSegment } from '@/tools/url-path'

/** The largest report read inline; a bigger one is left at its signed URL. */
const MAX_WORK_ITEM_REPORT_BYTES = 5 * 1024 * 1024

/**
 * Hosts Design Automation serves `reportUrl` from: the `dasprod-store` S3 bucket, addressed
 * globally or with a region (`dasprod-store.s3.amazonaws.com`,
 * `dasprod-store.s3.us-east-1.amazonaws.com` in the WorkItem reference examples). Bucket names
 * are global, so no other account can serve this host; any other host is refused.
 */
const REPORT_HOST_PATTERN = /^dasprod-store\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/

export interface AutodeskDesignAutomationReportInput {
  accessToken: string
  region?: string
  credentialRegion?: string
  workItemId: string
}

interface AutodeskDesignAutomationOperationContext {
  requestId: string
  signal?: AbortSignal
}

function reportUrlOf(value: string): string {
  if (!URL.canParse(value)) {
    throw new AutodeskOperationError('Autodesk returned an invalid report URL', 502)
  }
  const url = new URL(value)
  const host = url.hostname.toLowerCase()
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new AutodeskOperationError('Autodesk returned an insecure report URL', 502)
  }
  if (!REPORT_HOST_PATTERN.test(host)) {
    throw new AutodeskOperationError(
      `Autodesk returned a report URL on an unexpected host (${host}); open reportUrl from Get WorkItem Status instead`,
      502
    )
  }
  return value
}

/**
 * Reads a finished WorkItem's report (report.txt). Fetches the WorkItem status for a fresh signed
 * `reportUrl` (the URL expires), then downloads the report from Design Automation's storage
 * bucket, SSRF-guarded, without redirects or credentials, and capped at
 * {@link MAX_WORK_ITEM_REPORT_BYTES}.
 *
 * @see https://aps.autodesk.com/en/docs/design-automation/v3/reference/http/workitems-id-GET/
 */
export async function getWorkItemReport(
  input: AutodeskDesignAutomationReportInput,
  context: AutodeskDesignAutomationOperationContext
) {
  context.signal?.throwIfAborted()
  let url: string
  let headers: Record<string, string>
  try {
    url = designAutomationUrl(`/workitems/${safeUrlPathSegment(input.workItemId, 'WorkItem ID')}`)
    headers = designAutomationHeaders(input)
  } catch (error) {
    throw new AutodeskOperationError(getErrorMessage(error, 'Invalid request data'), 400)
  }
  const { data } = await autodeskJsonRequest(
    url,
    { method: 'GET', headers },
    { label: 'Design Automation WorkItem status', signal: context.signal }
  )
  const workItem = mapWorkItemStatus(data)
  if (!workItem.reportUrl) {
    throw new AutodeskOperationError(
      TERMINAL_WORK_ITEM_STATUSES.has(workItem.status)
        ? `WorkItem ${workItem.id || input.workItemId} (${workItem.status}) has no report`
        : `WorkItem ${workItem.id || input.workItemId} is still ${workItem.status}: its report is available once it finishes`,
      409
    )
  }

  const label = 'Design Automation report'
  try {
    const response = await secureFetchWithValidation(
      reportUrlOf(workItem.reportUrl),
      {
        profile: 'contentFetch',
        method: 'GET',
        maxRedirects: 0,
        maxResponseBytes: MAX_WORK_ITEM_REPORT_BYTES,
        signal: context.signal,
      },
      'reportUrl'
    )
    const buffer = await readStorageDownload(response, {
      maxBytes: MAX_WORK_ITEM_REPORT_BYTES,
      label,
      signal: context.signal,
    })
    return {
      success: true as const,
      output: {
        id: workItem.id || input.workItemId,
        status: workItem.status,
        report: buffer.toString('utf-8'),
        reportUrl: workItem.reportUrl,
      },
    }
  } catch (error) {
    context.signal?.throwIfAborted()
    if (isPayloadSizeLimitError(error)) {
      throw new AutodeskOperationError(
        `The report exceeds ${MAX_WORK_ITEM_REPORT_BYTES} bytes; open reportUrl from Get WorkItem Status instead`,
        413
      )
    }
    throw error
  }
}
