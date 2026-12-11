import { z } from 'zod'
import { getWorkItemReport } from '@/lib/internal/autodesk-design-automation/operations'
import {
  autodeskFailureResponse,
  invalidInputResponse,
} from '@/lib/internal/autodesk-oss/responses'
import type {
  InternalToolOperationHandler,
  InternalToolOperationResult,
} from '@/lib/internal/tool-operations/types'

const workItemReportInputSchema = z.object({
  accessToken: z.string().min(1, 'Access token is required'),
  region: z.string().optional(),
  credentialRegion: z.string().optional(),
  workItemId: z.string().trim().min(1, 'WorkItem ID is required').max(256),
})

export const executeAutodeskDesignAutomationTool: InternalToolOperationHandler<
  InternalToolOperationResult
> = async (request) => {
  request.signal?.throwIfAborted()
  if (request.toolId !== 'autodesk_design_automation_get_work_item_report') {
    return Response.json(
      { success: false, error: `Unsupported Autodesk Design Automation tool: ${request.toolId}` },
      { status: 500 }
    )
  }
  const parsed = workItemReportInputSchema.safeParse(request.input)
  if (!parsed.success) return invalidInputResponse(parsed.error)
  try {
    return Response.json(
      await getWorkItemReport(parsed.data, {
        requestId: request.requestId,
        signal: request.signal,
      })
    )
  } catch (error) {
    request.signal?.throwIfAborted()
    return autodeskFailureResponse(error, 'Reading the Design Automation report failed')
  }
}
