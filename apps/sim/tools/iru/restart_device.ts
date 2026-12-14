import { toBooleanFromInput } from '@sim/utils/coerce'
import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruRestartDeviceParams } from '@/tools/iru/types'

export const iruRestartDeviceTool = createIruDeviceActionTool<IruRestartDeviceParams>({
  id: 'iru_restart_device',
  name: 'Iru Restart Device',
  description: 'Restart one iPhone, iPad, Apple TV, or Mac after a person confirms it.',
  action: 'restart',
  confirm: {
    param: 'confirmRestart',
    action: 'restart this device',
    description: 'Explicit confirmation to restart this device, interrupting whoever is using it',
  },
  params: {
    notifyUser: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description:
        'On macOS 11.3 or later, ask the person at the Mac to restart when convenient instead of restarting at once; they can ignore it',
    },
  },
  body: (params) => (toBooleanFromInput(params.notifyUser) ? { NotifyUser: true } : {}),
})
