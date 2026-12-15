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

export const jumpcloudEraseDeviceTool: InternalToolConfig<
  JumpCloudDeviceActionParams,
  JumpCloudDeviceActionResponse
> = {
  id: 'jumpcloud_erase_device',
  name: 'JumpCloud Erase Device',
  description:
    'Permanently erase a Windows, Linux, or Mac device. This cannot be undone. A Mac must be enrolled in JumpCloud MDM and needs a six-digit PIN. An offline Windows or Linux device is erased when it comes back online.',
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
        'Six-digit PIN for erasing a Mac; required for a Mac and not used for Windows or Linux',
    },
  },
  operation: {
    input: createInternalToolOperationInput,
  },
  outputs: JUMPCLOUD_DEVICE_ACTION_OUTPUTS,
}
