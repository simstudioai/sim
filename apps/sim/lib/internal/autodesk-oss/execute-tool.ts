import {
  downloadAutodeskOssObject,
  uploadAutodeskOssObject,
} from '@/lib/internal/autodesk-oss/operations'
import {
  autodeskFailureResponse,
  invalidInputResponse,
  oversizedInputResponse,
} from '@/lib/internal/autodesk-oss/responses'
import {
  autodeskOssDownloadInputSchema,
  autodeskOssUploadInputSchema,
} from '@/lib/internal/autodesk-oss/schema'
import { createToolFileReader } from '@/lib/internal/principals/tool-file-reader'
import type {
  InternalToolOperationHandler,
  InternalToolOperationResult,
} from '@/lib/internal/tool-operations/types'

export const executeAutodeskOssTool: InternalToolOperationHandler<
  InternalToolOperationResult
> = async (request) => {
  request.signal?.throwIfAborted()
  const oversized = oversizedInputResponse(request.input)
  if (oversized) return oversized
  const context = {
    userId: request.context.userId,
    workspaceId: request.context.workspaceId,
    fileReader: createToolFileReader(request.context),
    requestId: request.requestId,
    signal: request.signal,
  }
  try {
    switch (request.toolId) {
      case 'autodesk_oss_upload_object': {
        const parsed = autodeskOssUploadInputSchema.safeParse(request.input)
        if (!parsed.success) return invalidInputResponse(parsed.error)
        return Response.json(await uploadAutodeskOssObject(parsed.data, context))
      }
      case 'autodesk_oss_download_object': {
        const parsed = autodeskOssDownloadInputSchema.safeParse(request.input)
        if (!parsed.success) return invalidInputResponse(parsed.error)
        return await downloadAutodeskOssObject(parsed.data, context)
      }
      default:
        return Response.json(
          { success: false, error: `Unsupported Autodesk OSS tool: ${request.toolId}` },
          { status: 500 }
        )
    }
  } catch (error) {
    request.signal?.throwIfAborted()
    return autodeskFailureResponse(error, 'Autodesk OSS request failed')
  }
}
