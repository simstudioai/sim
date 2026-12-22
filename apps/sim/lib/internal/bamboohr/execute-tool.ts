import { getErrorMessage } from '@sim/utils/errors'
import { DEFAULT_MAX_JSON_BODY_BYTES } from '@/lib/api/server/validation'
import { executeBambooHRUploadEmployeeFile } from '@/lib/internal/bamboohr/operations'
import { bambooHRUploadEmployeeFileInputSchema } from '@/lib/internal/bamboohr/schema'
import { createToolFileReader } from '@/lib/internal/principals/tool-file-reader'
import { parseInternalOperationInput } from '@/lib/internal/tool-operations/parse-contract-input'
import type { InternalToolOperationHandler } from '@/lib/internal/tool-operations/types'

export const executeBambooHRTool: InternalToolOperationHandler = async (request) => {
  request.signal?.throwIfAborted()
  const userId = request.context.userId
  if (!userId) {
    return Response.json({ success: false, error: 'Authentication required' }, { status: 401 })
  }
  if (request.toolId !== 'bamboohr_upload_employee_file') {
    return Response.json(
      { success: false, error: `Unsupported BambooHR tool: ${request.toolId}` },
      { status: 500 }
    )
  }
  const parsed = parseInternalOperationInput(
    { body: bambooHRUploadEmployeeFileInputSchema },
    request.input,
    { maxInputBytes: DEFAULT_MAX_JSON_BODY_BYTES }
  )
  if (!parsed.success) return parsed.response
  try {
    return await executeBambooHRUploadEmployeeFile(parsed.data.body, {
      userId,
      workspaceId: request.context.workspaceId,
      fileReader: createToolFileReader(request.context),
      requestId: request.requestId,
      signal: request.signal,
    })
  } catch (error) {
    request.signal?.throwIfAborted()
    return Response.json(
      { success: false, error: getErrorMessage(error, 'Unknown error') },
      { status: 500 }
    )
  }
}
