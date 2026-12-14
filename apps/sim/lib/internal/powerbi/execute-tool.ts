import { getErrorMessage } from '@sim/utils/errors'
import { DEFAULT_MAX_JSON_BODY_BYTES } from '@/lib/api/server/validation'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import {
  executePowerBIExportReport,
  PowerBIExportError,
} from '@/lib/internal/powerbi/export-report'
import { powerBIExportReportInputSchema } from '@/lib/internal/powerbi/schema'
import { parseInternalOperationInput } from '@/lib/internal/tool-operations/parse-contract-input'
import type {
  InternalToolOperationHandler,
  InternalToolOperationResult,
} from '@/lib/internal/tool-operations/types'

export const executePowerBITool: InternalToolOperationHandler<InternalToolOperationResult> = async (
  request
) => {
  request.signal?.throwIfAborted()
  if (request.toolId !== 'powerbi_export_report') {
    return Response.json(
      { success: false, error: `Unsupported Power BI tool: ${request.toolId}` },
      { status: 500 }
    )
  }
  const parsed = parseInternalOperationInput(
    { body: powerBIExportReportInputSchema },
    request.input,
    { maxInputBytes: DEFAULT_MAX_JSON_BODY_BYTES }
  )
  if (!parsed.success) return parsed.response
  try {
    return await executePowerBIExportReport(parsed.data.body, {
      requestId: request.requestId,
      signal: request.signal,
    })
  } catch (error) {
    request.signal?.throwIfAborted()
    const status =
      error instanceof PowerBIExportError
        ? error.status
        : isPayloadSizeLimitError(error)
          ? 413
          : 500
    return Response.json(
      { success: false, error: getErrorMessage(error, 'Power BI export failed') },
      { status }
    )
  }
}
