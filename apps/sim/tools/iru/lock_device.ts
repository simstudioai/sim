import type { IruDeviceActionResponse, IruLockDeviceParams } from '@/tools/iru/types'
import {
  IRU_ACTION_OUTPUTS,
  IRU_AUTH_PARAMS,
  IRU_DEVICE_ID_PARAM,
  IRU_OAUTH,
  iruConfirmParam,
  requireIruConfirmation,
} from '@/tools/iru/utils'
import { createInternalToolOperationInput } from '@/tools/operation-input'
import type { InternalToolConfig } from '@/tools/types'

/** Runs in process because it reads the device before locking it and discards the PIN in the reply. */
export const iruLockDeviceTool: InternalToolConfig<IruLockDeviceParams, IruDeviceActionResponse> = {
  id: 'iru_lock_device',
  name: 'Iru Lock Device',
  description:
    'Lock one Apple or Android device after a person confirms it. A Mac restarts and needs a PIN to unlock; the PIN is never returned here, so find it on the device record in Iru. Refuses a Mac on macOS 11.0 to 11.4, because locking an Apple silicon Mac before 11.5 deactivates it. The token also needs the Device ID permission.',
  version: '1.0.0',
  effect: 'write',
  oauth: IRU_OAUTH,
  params: {
    ...IRU_AUTH_PARAMS,
    ...IRU_DEVICE_ID_PARAM,
    confirmLock: iruConfirmParam(
      'Explicit confirmation to lock this device. A Mac restarts and cannot be used until someone enters the PIN shown on its device record in Iru'
    ),
    message: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Message shown on the locked device',
    },
    phoneNumber: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Phone number shown on the locked device; an Intel Mac does not show it',
    },
  },
  operation: {
    input: (params) => {
      requireIruConfirmation(params.confirmLock, 'lock this device')
      return createInternalToolOperationInput(params)
    },
  },
  outputs: IRU_ACTION_OUTPUTS,
}
