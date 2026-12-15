import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JumpCloudDeviceActionParams,
  JumpCloudDeviceActionResponse,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_DEVICE_ACTION_OUTPUTS,
  JUMPCLOUD_DEVICE_ID_PARAM,
  JUMPCLOUD_OAUTH,
} from '@/tools/jumpcloud/utils'
import { createInternalToolOperationInput } from '@/tools/operation-input'
import type { InternalToolConfig } from '@/tools/types'

export const jumpcloudLockDeviceTool: InternalToolConfig<
  JumpCloudDeviceActionParams,
  JumpCloudDeviceActionResponse
> = {
  id: 'jumpcloud_lock_device',
  name: 'JumpCloud Lock Device',
  description:
    'Lock a Windows, Linux, or Mac device. A Mac must be enrolled in JumpCloud MDM and needs a six-digit PIN, which unlocks it afterwards. An offline Windows or Linux device is locked when it comes back online.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    deviceId: JUMPCLOUD_DEVICE_ID_PARAM,
    pin: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description:
        'Six-digit Find My PIN that unlocks the Mac afterwards; required for a Mac and not used for Windows or Linux. Keep it',
    },
  },
  operation: {
    input: createInternalToolOperationInput,
  },
  outputs: JUMPCLOUD_DEVICE_ACTION_OUTPUTS,
}
