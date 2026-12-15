import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JumpCloudDeviceActionResponse,
  JumpCloudGetDeviceParams,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_DEVICE_ACTION_OUTPUTS,
  JUMPCLOUD_DEVICE_ID_PARAM,
  JUMPCLOUD_OAUTH,
} from '@/tools/jumpcloud/utils'
import { createInternalToolOperationInput } from '@/tools/operation-input'
import type { InternalToolConfig } from '@/tools/types'

export const jumpcloudShutdownDeviceTool: InternalToolConfig<
  JumpCloudGetDeviceParams,
  JumpCloudDeviceActionResponse
> = {
  id: 'jumpcloud_shutdown_device',
  name: 'JumpCloud Shut Down Device',
  description:
    'Shut down a Windows, Linux, or Mac device; unsaved work on it may be lost. A Mac must be enrolled in JumpCloud MDM. An offline Windows or Linux device is shut down when it comes back online.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    deviceId: JUMPCLOUD_DEVICE_ID_PARAM,
  },
  operation: {
    input: createInternalToolOperationInput,
  },
  outputs: JUMPCLOUD_DEVICE_ACTION_OUTPUTS,
}
