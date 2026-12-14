import type {
  JumpCloudDeviceActionResponse,
  JumpCloudRestartDeviceParams,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_DEVICE_ACTION_OUTPUTS,
  JUMPCLOUD_DEVICE_ID_PARAM,
  JUMPCLOUD_OAUTH,
  jumpcloudConfirmParam,
  requireJumpCloudConfirmation,
} from '@/tools/jumpcloud/utils'
import { createInternalToolOperationInput } from '@/tools/operation-input'
import type { InternalToolConfig } from '@/tools/types'

export const jumpcloudRestartDeviceTool: InternalToolConfig<
  JumpCloudRestartDeviceParams,
  JumpCloudDeviceActionResponse
> = {
  id: 'jumpcloud_restart_device',
  name: 'JumpCloud Restart Device',
  description:
    'Restart a Windows or Linux device; unsaved work on it may be lost. An offline device is restarted when it comes back online. Macs are refused.',
  version: '1.0.0',
  effect: 'write',
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    deviceId: JUMPCLOUD_DEVICE_ID_PARAM,
    confirmRestart: jumpcloudConfirmParam('restart this device'),
  },
  operation: {
    input: (params) => {
      requireJumpCloudConfirmation(params.confirmRestart, 'Confirm Restart')
      return createInternalToolOperationInput(params)
    },
  },
  outputs: JUMPCLOUD_DEVICE_ACTION_OUTPUTS,
}
