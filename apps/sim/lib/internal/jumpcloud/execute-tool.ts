import { runJumpCloudDeviceAction } from '@/lib/internal/jumpcloud/operations/device-action'
import { executeToolOperationImplementation } from '@/lib/internal/tool-operations/execute'
import type { InternalToolOperationHandler } from '@/lib/internal/tool-operations/types'

export const executeJumpCloudTool: InternalToolOperationHandler = async (request) => {
  switch (request.toolId) {
    case 'jumpcloud_lock_device':
      return executeToolOperationImplementation(runJumpCloudDeviceAction('lock'), request)
    case 'jumpcloud_restart_device':
      return executeToolOperationImplementation(runJumpCloudDeviceAction('restart'), request)
    case 'jumpcloud_shutdown_device':
      return executeToolOperationImplementation(runJumpCloudDeviceAction('shutdown'), request)
    case 'jumpcloud_erase_device':
      return executeToolOperationImplementation(runJumpCloudDeviceAction('erase'), request)
    default:
      return Response.json(
        { success: false, error: `Unsupported jumpcloud tool: ${request.toolId}` },
        { status: 500 }
      )
  }
}
