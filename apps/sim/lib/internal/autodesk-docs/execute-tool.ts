import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { z } from 'zod'
import { getValidationErrorMessage } from '@/lib/api/server'
import { DEFAULT_MAX_JSON_BODY_BYTES } from '@/lib/api/server/validation'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import { AutodeskDocsOperationError } from '@/lib/internal/autodesk-docs/errors'
import {
  executeAutodeskDocsDownloadFile,
  executeAutodeskDocsUploadFile,
} from '@/lib/internal/autodesk-docs/operations'
import {
  autodeskDocsDownloadFileInputSchema,
  autodeskDocsUploadFileInputSchema,
} from '@/lib/internal/autodesk-docs/schema'
import type {
  InternalToolOperationHandler,
  InternalToolOperationResult,
} from '@/lib/internal/tool-operations/types'

const logger = createLogger('AutodeskDocsToolExecution')

function errorResponse(error: string, status: number): Response {
  return Response.json({ success: false, error }, { status })
}

function inputSizeError(input: unknown): Response | null {
  let serialized: string
  try {
    serialized = JSON.stringify(input) ?? ''
  } catch {
    return errorResponse('Invalid request data', 400)
  }
  return Buffer.byteLength(serialized) > DEFAULT_MAX_JSON_BODY_BYTES
    ? errorResponse(
        `Request body exceeds the maximum allowed size of ${DEFAULT_MAX_JSON_BODY_BYTES} bytes`,
        413
      )
    : null
}

function validationError(error: z.ZodError): Response {
  return errorResponse(getValidationErrorMessage(error, 'Invalid request data'), 400)
}

export const executeAutodeskDocsTool: InternalToolOperationHandler<
  InternalToolOperationResult
> = async (request) => {
  request.signal?.throwIfAborted()
  const sizeError = inputSizeError(request.input)
  if (sizeError) return sizeError
  const context = {
    requestId: request.requestId,
    signal: request.signal,
    userId: request.context.userId,
  }
  try {
    switch (request.toolId) {
      case 'autodesk_docs_upload_file': {
        const parsed = autodeskDocsUploadFileInputSchema.safeParse(request.input)
        if (!parsed.success) return validationError(parsed.error)
        return Response.json(await executeAutodeskDocsUploadFile(parsed.data, context))
      }
      case 'autodesk_docs_download_file': {
        const parsed = autodeskDocsDownloadFileInputSchema.safeParse(request.input)
        if (!parsed.success) return validationError(parsed.error)
        return await executeAutodeskDocsDownloadFile(parsed.data, context)
      }
      default:
        return errorResponse(`Unsupported Autodesk Docs tool: ${request.toolId}`, 500)
    }
  } catch (error) {
    request.signal?.throwIfAborted()
    if (error instanceof AutodeskDocsOperationError) {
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
