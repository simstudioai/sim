import type {
  JumpCloudDeviceActionResponse,
  JumpCloudEraseDeviceParams,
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

export const jumpcloudEraseDeviceTool: InternalToolConfig<
  JumpCloudEraseDeviceParams,
  JumpCloudDeviceActionResponse
> = {
  id: 'jumpcloud_erase_device',
  name: 'JumpCloud Erase Device',
  description:
    'Permanently erase a Windows or Linux device. This cannot be undone. An offline device is erased when it comes back online. Macs are refused.',
  version: '1.0.0',
  effect: 'write',
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    deviceId: JUMPCLOUD_DEVICE_ID_PARAM,
    confirmErase: jumpcloudConfirmParam('permanently erase this device'),
  },
  operation: {
    input: (params) => {
      requireJumpCloudConfirmation(params.confirmErase, 'Confirm Erase')
      return createInternalToolOperationInput(params)
    },
  },
  outputs: JUMPCLOUD_DEVICE_ACTION_OUTPUTS,
}
