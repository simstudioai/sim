import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import {
  executeAutodeskDocsDownloadFile,
  executeAutodeskDocsUploadFile,
} from '@/lib/internal/autodesk-docs/operations'
import {
  autodeskDocsDownloadFileInputSchema,
  autodeskDocsUploadFileInputSchema,
} from '@/lib/internal/autodesk-docs/schema'
import { AutodeskOperationError } from '@/lib/internal/autodesk-oss/client'
import { invalidInputResponse, oversizedInputResponse } from '@/lib/internal/autodesk-oss/responses'
import { createToolFileReader } from '@/lib/internal/principals/tool-file-reader'
import type {
  InternalToolOperationHandler,
  InternalToolOperationResult,
} from '@/lib/internal/tool-operations/types'

const logger = createLogger('AutodeskDocsToolExecution')

function errorResponse(error: string, status: number): Response {
  return Response.json({ success: false, error }, { status })
}

export const executeAutodeskDocsTool: InternalToolOperationHandler<
  InternalToolOperationResult
> = async (request) => {
  request.signal?.throwIfAborted()
  const sizeError = oversizedInputResponse(request.input)
  if (sizeError) return sizeError
  const context = {
    requestId: request.requestId,
    signal: request.signal,
    userId: request.context.userId,
    workspaceId: request.context.workspaceId,
    fileReader: createToolFileReader(request.context),
  }
  try {
    switch (request.toolId) {
      case 'autodesk_docs_upload_file': {
        const parsed = autodeskDocsUploadFileInputSchema.safeParse(request.input)
        if (!parsed.success) return invalidInputResponse(parsed.error)
        return Response.json(await executeAutodeskDocsUploadFile(parsed.data, context))
      }
      case 'autodesk_docs_download_file': {
        const parsed = autodeskDocsDownloadFileInputSchema.safeParse(request.input)
        if (!parsed.success) return invalidInputResponse(parsed.error)
        return await executeAutodeskDocsDownloadFile(parsed.data, context)
      }
      default:
        return errorResponse(`Unsupported Autodesk Docs tool: ${request.toolId}`, 500)
    }
  } catch (error) {
    request.signal?.throwIfAborted()
    if (error instanceof AutodeskOperationError) {
      return errorResponse(error.message, error.status)
    }
    if (isPayloadSizeLimitError(error)) {
      return errorResponse(getErrorMessage(error, 'File is too large'), 413)
    }
    const message = getErrorMessage(error, 'Unknown error occurred')
    logger.error('Autodesk Docs operation failed', {
      toolId: request.toolId,
      error: message,
      requestId: request.requestId,
    })
    return errorResponse(message, 500)
  }
}
