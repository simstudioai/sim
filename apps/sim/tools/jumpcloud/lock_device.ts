import type {
  JumpCloudDeviceActionResponse,
  JumpCloudLockDeviceParams,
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

export const jumpcloudLockDeviceTool: InternalToolConfig<
  JumpCloudLockDeviceParams,
  JumpCloudDeviceActionResponse
> = {
  id: 'jumpcloud_lock_device',
  name: 'JumpCloud Lock Device',
  description:
    'Lock a Windows or Linux device. An offline device is locked when it comes back online. Macs are refused.',
  version: '1.0.0',
  effect: 'write',
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    deviceId: JUMPCLOUD_DEVICE_ID_PARAM,
    confirmLock: jumpcloudConfirmParam('lock this device'),
  },
  operation: {
    input: (params) => {
      requireJumpCloudConfirmation(params.confirmLock, 'Confirm Lock')
      return createInternalToolOperationInput(params)
    },
  },
  outputs: JUMPCLOUD_DEVICE_ACTION_OUTPUTS,
}
