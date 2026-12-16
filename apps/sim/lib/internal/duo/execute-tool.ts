import { getErrorMessage } from '@sim/utils/errors'
import { z } from 'zod'
import {
  checkPasscode,
  confirmPerson,
  DuoOperationError,
  duoPasscodeSchema,
  duoPromptSchema,
} from '@/lib/internal/duo/operations'
import { executeToolOperationImplementation } from '@/lib/internal/tool-operations/execute'
import type {
  InternalToolOperationCall,
  InternalToolOperationHandler,
  InternalToolOperationImplementation,
} from '@/lib/internal/tool-operations/types'

type DuoOperation = InternalToolOperationImplementation<Record<string, unknown>>

const sendPush: DuoOperation = async (input, signal) => ({
  success: true,
  output: await confirmPerson(duoPromptSchema.parse(input), signal),
})

const verifyPasscode: DuoOperation = async (input, signal) => ({
  success: true,
  output: await checkPasscode(duoPasscodeSchema.parse(input), signal),
})

/** Duo's own failures keep Duo's status; anything the input schema refuses is a 400. */
async function runDuoOperation(operation: DuoOperation, request: InternalToolOperationCall) {
  try {
    return await executeToolOperationImplementation(operation, request)
  } catch (error) {
    request.signal?.throwIfAborted()
    if (error instanceof z.ZodError) {
      return Response.json(
        { success: false, error: error.issues[0]?.message ?? 'Invalid request data' },
        { status: 400 }
      )
    }
    return Response.json(
      { success: false, error: getErrorMessage(error, 'Duo request failed') },
      { status: error instanceof DuoOperationError ? error.status : 500 }
    )
  }
}

export const executeDuoTool: InternalToolOperationHandler = async (request) => {
  switch (request.toolId) {
    case 'duo_send_push':
      return runDuoOperation(sendPush, request)
    case 'duo_verify_passcode':
      return runDuoOperation(verifyPasscode, request)
    default:
      return Response.json(
        { success: false, error: `Unsupported Duo tool: ${request.toolId}` },
        { status: 500 }
      )
  }
}
