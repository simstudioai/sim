import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { ZodError } from 'zod'
import { OracleP6Error } from '@/lib/internal/oracle-p6/errors'
import { executeOracleP6Operation, isOracleP6ToolId } from '@/lib/internal/oracle-p6/operations'
import type { InternalToolOperationHandler } from '@/lib/internal/tool-operations/types'

const logger = createLogger('OracleP6ToolExecution')

export const executeOracleP6Tool: InternalToolOperationHandler = async ({
  toolId,
  input,
  signal,
  requestId,
}) => {
  signal?.throwIfAborted()
  if (!isOracleP6ToolId(toolId)) {
    return Response.json(
      { success: false, output: {}, error: `Unsupported Oracle P6 tool: ${toolId}` },
      { status: 500 }
    )
  }

  try {
    return Response.json(await executeOracleP6Operation(toolId, input, signal))
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof OracleP6Error) {
      return Response.json(
        { success: false, output: {}, error: error.message },
        { status: error.status }
      )
    }
    if (error instanceof ZodError) {
      return Response.json(
        {
          success: false,
          output: {},
          error: error.issues[0]?.message ?? 'Invalid Oracle P6 input',
        },
        { status: 400 }
      )
    }
    logger.error('Oracle P6 operation failed', {
      error: getErrorMessage(error, 'Unknown error'),
      requestId,
      toolId,
    })
    return Response.json(
      { success: false, output: {}, error: 'Oracle P6 request failed' },
      { status: 500 }
    )
  }
}
