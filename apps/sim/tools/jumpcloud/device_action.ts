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

interface JumpCloudDeviceActionDefinition {
  id: string
  name: string
  description: string
  /** Describes the `pin` param, for the actions a Mac needs a PIN for; omitted, it has none. */
  pinDescription?: string
}

/**
 * Builds a device action tool. The server operation picks the route from the device's platform,
 * so every action shares the same params, apart from the PIN, and the same outputs.
 */
export function createJumpCloudDeviceActionTool(
  definition: JumpCloudDeviceActionDefinition
): InternalToolConfig<JumpCloudDeviceActionParams, JumpCloudDeviceActionResponse> {
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
    version: '1.0.0',
    effect: 'write',
    errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
    oauth: JUMPCLOUD_OAUTH,
    params: {
      ...JUMPCLOUD_AUTH_PARAMS,
      deviceId: JUMPCLOUD_DEVICE_ID_PARAM,
      ...(definition.pinDescription
        ? {
            pin: {
              type: 'string',
              required: false,
              visibility: 'user-only',
              description: definition.pinDescription,
            },
          }
        : {}),
    },
    operation: {
      input: createInternalToolOperationInput,
    },
    outputs: JUMPCLOUD_DEVICE_ACTION_OUTPUTS,
  }
}
