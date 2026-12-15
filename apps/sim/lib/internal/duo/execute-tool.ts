import { getErrorMessage } from '@sim/utils/errors'
import { z } from 'zod'
import {
  checkPasscode,
  confirmPerson,
  DuoOperationError,
  duoPasscodeSchema,
  duoPromptSchema,
} from '@/lib/internal/duo/operations'
import type { InternalToolOperationHandler } from '@/lib/internal/tool-operations/types'

async function runDuoTool(toolId: string, input: unknown, signal?: AbortSignal) {
  switch (toolId) {
    case 'duo_send_push':
      return confirmPerson(duoPromptSchema.parse(input), signal)
    case 'duo_verify_passcode':
      return checkPasscode(duoPasscodeSchema.parse(input), signal)
    default:
      throw new Error(`Unsupported Duo tool: ${toolId}`)
  }
}

export const executeDuoTool: InternalToolOperationHandler = async (request) => {
  request.signal?.throwIfAborted()
  try {
    const output = await runDuoTool(request.toolId, request.input, request.signal)
    return Response.json({ success: true, output })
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
