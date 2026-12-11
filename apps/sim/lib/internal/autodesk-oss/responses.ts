import { getErrorMessage } from '@sim/utils/errors'
import type { z } from 'zod'
import { getValidationErrorMessage } from '@/lib/api/server'
import { DEFAULT_MAX_JSON_BODY_BYTES } from '@/lib/api/server/validation'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import { AutodeskOperationError } from '@/lib/internal/autodesk-oss/client'

/** Rejects an operation input too large to be a legitimate tool call, before parsing it. */
export function oversizedInputResponse(input: unknown): Response | null {
  let serialized: string
  try {
    serialized = JSON.stringify(input) ?? ''
  } catch {
    return Response.json({ success: false, error: 'Invalid request data' }, { status: 400 })
  }
  if (Buffer.byteLength(serialized, 'utf8') <= DEFAULT_MAX_JSON_BODY_BYTES) return null
  return Response.json(
    {
      success: false,
      error: `Request body exceeds the maximum allowed size of ${DEFAULT_MAX_JSON_BODY_BYTES} bytes`,
    },
    { status: 413 }
  )
}

export function invalidInputResponse(error: z.ZodError): Response {
  return Response.json(
    { success: false, error: getValidationErrorMessage(error, 'Invalid request data') },
    { status: 400 }
  )
}

/** The tool result for a failure: the APS status where known, 413 for a size cap, else 500. */
export function autodeskFailureResponse(error: unknown, fallback: string): Response {
  const status =
    error instanceof AutodeskOperationError
      ? error.status
      : isPayloadSizeLimitError(error)
        ? 413
        : 500
  return Response.json({ success: false, error: getErrorMessage(error, fallback) }, { status })
}
