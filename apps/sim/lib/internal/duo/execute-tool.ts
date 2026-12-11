import { getErrorMessage } from '@sim/utils/errors'
import { z } from 'zod'
import {
  confirmPerson,
  type DuoConfirmationInput,
  DuoOperationError,
} from '@/lib/internal/duo/operations'
import type { InternalToolOperationHandler } from '@/lib/internal/tool-operations/types'

const optionalText = z.string().trim().optional()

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
  device: z.string().trim().min(1),
  wait: z.boolean(),
  pushType: optionalText,
  pushInfo: z.string().max(19_999, 'Push details are too long').optional(),
  displayUsername: optionalText,
})

const passcodeSchema = z.object({
  ...authShape,
  factor: z.literal('passcode'),
  passcode: z.string().trim().min(1, 'Passcode is required'),
})

export const executeDuoTool: InternalToolOperationHandler = async (request) => {
  request.signal?.throwIfAborted()
  const schema =
    request.toolId === 'duo_send_push'
      ? pushSchema
      : request.toolId === 'duo_verify_passcode'
        ? passcodeSchema
        : undefined
  if (!schema) {
    return Response.json(
      { success: false, error: `Unsupported Duo tool: ${request.toolId}` },
      { status: 500 }
    )
  }
  const parsed = schema.safeParse(request.input)
  if (!parsed.success) {
    return Response.json(
      { success: false, error: parsed.error.issues[0]?.message ?? 'Invalid request data' },
      { status: 400 }
    )
  }
  try {
    const input: DuoConfirmationInput = parsed.data
    return Response.json({ success: true, output: await confirmPerson(input, request.signal) })
  } catch (error) {
    request.signal?.throwIfAborted()
    return Response.json(
      { success: false, error: getErrorMessage(error, 'Duo request failed') },
      { status: error instanceof DuoOperationError ? error.status : 500 }
    )
  }
}
