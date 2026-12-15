import { getErrorMessage } from '@sim/utils/errors'
import { z } from 'zod'
import { AutodeskFormaOperationError } from '@/lib/internal/autodesk-forma/errors'
import { exportSheets } from '@/lib/internal/autodesk-forma/operations'
import { isInternalToolFileResult } from '@/lib/internal/tool-operations/file-result'
import type {
  InternalToolOperationHandler,
  InternalToolOperationResult,
} from '@/lib/internal/tool-operations/types'

const exportSheetsInputSchema = z.object({
  accessToken: z.string().min(1, 'Access token is required'),
  projectId: z.string().min(1, 'Project ID is required'),
  userId: z.string().optional(),
  body: z.object({
    sheets: z.array(z.string().min(1)).min(1).max(1000),
    options: z.record(z.string(), z.unknown()).optional(),
  }),
  outputFileName: z.string().max(255).optional(),
  waitForCompletion: z.boolean(),
})

export const executeAutodeskFormaTool: InternalToolOperationHandler<
  InternalToolOperationResult
> = async (request) => {
  request.signal?.throwIfAborted()
  if (request.toolId !== 'autodesk_forma_export_sheets') {
    return Response.json(
      { success: false, error: `Unsupported Autodesk Forma tool: ${request.toolId}` },
      { status: 500 }
    )
  }
  const parsed = exportSheetsInputSchema.safeParse(request.input)
  if (!parsed.success) {
    return Response.json({ success: false, error: 'Invalid request data' }, { status: 400 })
  }
  try {
    const result = await exportSheets(parsed.data, {
      requestId: request.requestId,
      signal: request.signal,
    })
    return isInternalToolFileResult(result) ? result : Response.json(result)
  } catch (error) {
    request.signal?.throwIfAborted()
    if (error instanceof AutodeskFormaOperationError) {
      return Response.json({ success: false, error: error.message }, { status: error.status })
    }
    return Response.json(
      { success: false, error: getErrorMessage(error, 'Autodesk sheet export failed') },
      { status: 500 }
    )
  }
}
