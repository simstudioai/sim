import { executeIruLockDeviceOperation } from '@/lib/internal/iru/operations/lock-device'
import { executeToolOperationImplementation } from '@/lib/internal/tool-operations/execute'
import type { InternalToolOperationHandler } from '@/lib/internal/tool-operations/types'

export const executeIruTool: InternalToolOperationHandler = async (request) => {
  switch (request.toolId) {
    case 'iru_lock_device':
      return executeToolOperationImplementation(executeIruLockDeviceOperation, request)
    default:
      return Response.json(
        { success: false, error: `Unsupported Iru tool: ${request.toolId}` },
        { status: 500 }
      )
  }
}
