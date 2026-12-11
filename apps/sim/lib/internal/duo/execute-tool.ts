import { getErrorMessage } from '@sim/utils/errors'
import { z } from 'zod'
import { checkPasscode, confirmPerson, DuoOperationError } from '@/lib/internal/duo/operations'
import type { InternalToolOperationHandler } from '@/lib/internal/tool-operations/types'

const optionalText = z.string().optional()

const authShape = {
  accessToken: z.string().min(1),
  domain: z.string().min(1),
  providerWorkspaceId: z.string().min(1),
  username: optionalText,
  userId: optionalText,
  ipAddress: optionalText,
}

const pushSchema = z.object({
  ...authShape,
  factor: z.enum(['push', 'phone']),
  device: z.string().min(1),
  wait: z.boolean(),
  pushType: optionalText,
  pushInfo: z.string().max(19_999, 'Push details are too long').optional(),
  displayUsername: optionalText,
})

const passcodeSchema = z.object({
  ...authShape,
  factor: z.literal('passcode'),
  passcode: z.string().min(1, 'Passcode is required'),
})

async function runDuoTool(toolId: string, input: unknown, signal?: AbortSignal) {
  switch (toolId) {
    case 'duo_send_push':
      return confirmPerson(pushSchema.parse(input), signal)
    case 'duo_verify_passcode':
      return checkPasscode(passcodeSchema.parse(input), signal)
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
