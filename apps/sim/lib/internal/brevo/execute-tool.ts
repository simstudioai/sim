import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import { brevoSendEmailInputSchema, executeBrevoSendEmail } from '@/lib/internal/brevo/operations'
import { createToolFileReader } from '@/lib/internal/principals/tool-file-reader'
import type { InternalToolOperationHandler } from '@/lib/internal/tool-operations/types'

const logger = createLogger('BrevoToolExecution')

/** Brevo Send Email, which can carry picked files that are read here rather than in the request. */
export const executeBrevoTool: InternalToolOperationHandler = async (request) => {
  request.signal?.throwIfAborted()
  if (!request.context.userId) {
    return Response.json({ message: 'Unauthorized' }, { status: 401 })
  }
  const input = brevoSendEmailInputSchema.safeParse(request.input)
  if (!input.success) {
    return Response.json({ message: 'Invalid request data' }, { status: 400 })
  }
  try {
    return await executeBrevoSendEmail(input.data, {
      userId: request.context.userId,
      workspaceId: request.context.workspaceId,
      fileReader: createToolFileReader(request.context),
      requestId: request.requestId,
      signal: request.signal,
    })
  } catch (error) {
    request.signal?.throwIfAborted()
    const message = getErrorMessage(error, 'Brevo request failed')
    logger.error('Brevo operation failed', {
      error: message,
      requestId: request.requestId,
      toolId: request.toolId,
    })
    return Response.json({ message }, { status: isPayloadSizeLimitError(error) ? 413 : 500 })
  }
}
