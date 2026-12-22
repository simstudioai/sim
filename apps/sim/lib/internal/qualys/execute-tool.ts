import { createLogger } from '@sim/logger'
import { isRecordLike } from '@sim/utils/object'
import { QualysOperationError } from '@/lib/internal/qualys/errors'
import { executeQualysOperation } from '@/lib/internal/qualys/operations'
import { qualysOperationInputSchema } from '@/lib/internal/qualys/schema'
import { isInternalToolFileResult } from '@/lib/internal/tool-operations/file-result'
import type {
  InternalToolOperationHandler,
  InternalToolOperationResult,
} from '@/lib/internal/tool-operations/types'

const logger = createLogger('QualysTool')

/** Executes the Qualys tool family in process, with the saved credential's token and platform. */
export const executeQualysTool: InternalToolOperationHandler<InternalToolOperationResult> = async (
  request
) => {
  request.signal?.throwIfAborted()
  const input = request.input
  if (
    !isRecordLike(input) ||
    typeof input.accessToken !== 'string' ||
    input.accessToken.length === 0
  ) {
    return Response.json(
      { success: false, error: 'Connect a Qualys credential before running this operation' },
      { status: 400 }
    )
  }
  const provided = Object.fromEntries(
    Object.entries(input).filter(
      ([, value]) => value !== null && value !== undefined && value !== ''
    )
  )
  const parsed = qualysOperationInputSchema.safeParse({ ...provided, operation: request.toolId })
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const field = issue?.path.join('.')
    return Response.json(
      {
        success: false,
        error: issue ? `${field ? `${field}: ` : ''}${issue.message}` : 'Validation error',
      },
      { status: 400 }
    )
  }

  try {
    const result = await executeQualysOperation(parsed.data, request.signal)
    request.signal?.throwIfAborted()
    return isInternalToolFileResult(result)
      ? result
      : Response.json({ success: true, output: result })
  } catch (error) {
    request.signal?.throwIfAborted()
    if (error instanceof QualysOperationError) {
      return Response.json(
        { success: false, error: error.message },
        {
          status: error.status,
          ...(error.retryAfterSeconds === undefined
            ? {}
            : { headers: { 'Retry-After': String(error.retryAfterSeconds) } }),
        }
      )
    }
    logger.error('Qualys operation failed', {
      requestId: request.requestId,
      toolId: request.toolId,
      error: error instanceof Error ? error.name : 'unknown',
    })
    return Response.json({ success: false, error: 'Qualys request failed' }, { status: 502 })
  }
}
