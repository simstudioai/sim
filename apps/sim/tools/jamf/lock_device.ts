import { createJamfMdmCommandTool } from '@/tools/jamf/builders'
import type { JamfLockDeviceParams } from '@/tools/jamf/types'
import { jamfPin, jamfText } from '@/tools/jamf/utils'

/**
 * A Mac locked without a known PIN may have to be erased, so a computer always needs one. A
 * mobile device takes no PIN, and one given for it is refused rather than dropped: it usually
 * means the device is really a Mac.
 */
function lockPin(params: JamfLockDeviceParams): string | undefined {
  const pin = jamfPin(params.unlockPassword)
  if (params.deviceKind === 'mobile') {
    if (!pin) return undefined
    throw new Error('An unlock PIN is only for a computer. Clear it to lock a mobile device')
  }
  if (params.deviceKind !== 'computer') throw new Error('Device kind must be computer or mobile')
  if (!pin) throw new Error('Enter a six-digit unlock PIN to lock a computer')
  return pin
}

export const jamfLockDeviceTool = createJamfMdmCommandTool<JamfLockDeviceParams>({
  id: 'jamf_lock_device',
  name: 'Jamf Lock Device',
  description: 'Lock one device. A locked Mac restarts and needs the PIN to unlock',
  commandType: 'DEVICE_LOCK',
  params: {
    deviceKind: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Kind of device: computer or mobile. A computer also needs an unlock PIN. Choosing mobile for a Mac locks it with no PIN, and it may then have to be erased',
    },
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
      description: 'Phone number shown on the locked device',
    },
    unlockPassword: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description:
        'Six-digit PIN that unlocks a Mac; required for a computer and refused for a mobile device. Keep it: without it the Mac may have to be erased',
    },
  },
  options: (params) => ({
    message: jamfText(params.message),
    phoneNumber: jamfText(params.phoneNumber),
    pin: lockPin(params),
  }),
})
