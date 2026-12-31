import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import {
  executeFreshserviceWrite,
  freshserviceWriteInputSchema,
} from '@/lib/internal/freshservice/operations'
import { createToolFileReader } from '@/lib/internal/principals/tool-file-reader'
import type { InternalToolOperationHandler } from '@/lib/internal/tool-operations/types'

const logger = createLogger('FreshserviceToolExecution')

/** Freshservice writes that can carry files, which are read here rather than in the request. */
export const executeFreshserviceTool: InternalToolOperationHandler = async (request) => {
  request.signal?.throwIfAborted()
  if (!request.context.userId) {
    return Response.json({ message: 'Unauthorized' }, { status: 401 })
  }
  const input = freshserviceWriteInputSchema.safeParse(request.input)
  if (!input.success) {
    return Response.json({ message: 'Invalid request data' }, { status: 400 })
  }
  try {
    return await executeFreshserviceWrite(request.toolId, input.data, {
      userId: request.context.userId,
      workspaceId: request.context.workspaceId,
      fileReader: createToolFileReader(request.context),
      requestId: request.requestId,
      signal: request.signal,
    })
  } catch (error) {
    request.signal?.throwIfAborted()
    const message = getErrorMessage(error, 'Freshservice request failed')
    logger.error('Freshservice operation failed', {
      error: message,
      requestId: request.requestId,
      toolId: request.toolId,
    })
    return Response.json({ message }, { status: isPayloadSizeLimitError(error) ? 413 : 500 })
  }
}
