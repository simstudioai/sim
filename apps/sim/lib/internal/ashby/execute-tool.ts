import { getValidationErrorMessage } from '@/lib/api/server'
import { executeAshbyDownload, executeAshbyUpload } from '@/lib/internal/ashby/operations'
import { ashbyDownloadInputSchema, ashbyUploadInputSchema } from '@/lib/internal/ashby/schema'
import { createToolFileReader } from '@/lib/internal/principals/tool-file-reader'
import type {
  InternalToolOperationHandler,
  InternalToolOperationResult,
} from '@/lib/internal/tool-operations/types'

export const executeAshbyTool: InternalToolOperationHandler<InternalToolOperationResult> = async (
  request
) => {
  request.signal?.throwIfAborted()
  if (!request.context.userId)
    return Response.json({ success: false, error: 'Authentication required' }, { status: 401 })
  if (request.toolId === 'ashby_get_file') {
    const parsed = ashbyDownloadInputSchema.safeParse(request.input)
    if (!parsed.success) {
      return Response.json(
        { success: false, error: getValidationErrorMessage(parsed.error, 'Invalid file input') },
        { status: 400 }
      )
    }
    return executeAshbyDownload(parsed.data, request.signal)
  }
  if (request.toolId !== 'ashby_upload_resume' && request.toolId !== 'ashby_upload_candidate_file')
    return Response.json(
      { success: false, error: `Unsupported Ashby tool: ${request.toolId}` },
      { status: 500 }
    )
  const parsed = ashbyUploadInputSchema.safeParse(request.input)
  if (!parsed.success)
    return Response.json(
      { success: false, error: getValidationErrorMessage(parsed.error, 'Invalid request data') },
      { status: 400 }
    )
  return executeAshbyUpload(
    parsed.data,
    request.toolId === 'ashby_upload_resume' ? 'resume' : 'file',
    {
      userId: request.context.userId,
      workspaceId: request.context.workspaceId,
      fileReader: createToolFileReader(request.context),
      requestId: request.requestId,
      signal: request.signal,
    }
  )
}
