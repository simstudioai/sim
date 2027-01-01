import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { z } from 'zod'
import { DEFAULT_MAX_JSON_BODY_BYTES } from '@/lib/api/server/validation'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import { createToolFileReader } from '@/lib/internal/principals/tool-file-reader'
import { SAP_CONCUR_TOOL_IDS } from '@/lib/internal/sap-concur/catalog'
import { describeSapConcurFetchError } from '@/lib/internal/sap-concur/client'
import {
  executeSapConcurApiOperation,
  executeSapConcurUploadOperation,
  type SapConcurOperationContext,
  SapConcurOperationError,
  type SapConcurOperationResult,
} from '@/lib/internal/sap-concur/operations'
import {
  sapConcurApiInputSchema,
  sapConcurUploadInputSchema,
} from '@/lib/internal/sap-concur/schema'
import type {
  InternalToolOperationCall,
  InternalToolOperationHandler,
} from '@/lib/internal/tool-operations/types'

const logger = createLogger('SapConcurToolExecution')

const SAP_CONCUR_TOOL_ID_SET = new Set<string>(SAP_CONCUR_TOOL_IDS)

const SAP_CONCUR_UPLOAD_TOOL_IDS = new Set([
  'sap_concur_upload_receipt_image',
  'sap_concur_create_quick_expense_with_image',
])

function validationResponse(error: z.ZodError): Response {
  return Response.json(
    {
      success: false,
      error: error.issues[0]?.message || 'Validation failed',
    },
    { status: 400 }
  )
}

function inputSizeResponse(input: unknown): Response | null {
  let serialized: string
  try {
    serialized = JSON.stringify(input) ?? ''
  } catch {
    return Response.json({ success: false, error: 'Validation failed' }, { status: 400 })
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

function isSapConcurToolId(toolId: string): boolean {
  return SAP_CONCUR_TOOL_ID_SET.has(toolId)
}

async function dispatch(
  request: InternalToolOperationCall,
  context: SapConcurOperationContext
): Promise<SapConcurOperationResult | Response> {
  if (!isSapConcurToolId(request.toolId)) {
    return Response.json(
      { success: false, error: `Unsupported SAP Concur tool: ${request.toolId}` },
      { status: 500 }
    )
  }

  if (SAP_CONCUR_UPLOAD_TOOL_IDS.has(request.toolId)) {
    if (!request.context.userId) {
      return Response.json({ success: false, error: 'Authentication required' }, { status: 401 })
    }
    const parsed = sapConcurUploadInputSchema.safeParse(request.input)
    if (!parsed.success) return validationResponse(parsed.error)
    return executeSapConcurUploadOperation(parsed.data, context)
  }

  const parsed = sapConcurApiInputSchema.safeParse(request.input)
  if (!parsed.success) return validationResponse(parsed.error)
  return executeSapConcurApiOperation(parsed.data, context)
}

export const executeSapConcurTool: InternalToolOperationHandler = async (request) => {
  request.signal?.throwIfAborted()
  const tooLarge = inputSizeResponse(request.input)
  if (tooLarge) return tooLarge
  try {
    const result = await dispatch(request, {
      requestId: request.requestId,
      signal: request.signal,
      userId: request.context.userId,
      workspaceId: request.context.workspaceId,
      fileReader: createToolFileReader(request.context),
    })
    request.signal?.throwIfAborted()
    return result instanceof Response
      ? result
      : Response.json(result.body, { headers: result.headers })
  } catch (error) {
    request.signal?.throwIfAborted()
    if (error instanceof SapConcurOperationError) {
      return Response.json(error.body, { status: error.status, headers: error.headers })
    }
    if (isPayloadSizeLimitError(error)) {
      return Response.json({ success: false, error: error.message }, { status: 413 })
    }
    const message = describeSapConcurFetchError(error)
    logger.error('SAP Concur operation failed', {
      error: getErrorMessage(error),
      requestId: request.requestId,
      toolId: request.toolId,
    })
    return Response.json({ success: false, error: message }, { status: 500 })
  }
}
