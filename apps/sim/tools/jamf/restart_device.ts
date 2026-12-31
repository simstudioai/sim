import { createJamfMdmCommandTool } from '@/tools/jamf/builders'
import type { JamfRestartDeviceParams } from '@/tools/jamf/types'

export const jamfRestartDeviceTool = createJamfMdmCommandTool<JamfRestartDeviceParams>({
  id: 'jamf_restart_device',
  name: 'Jamf Restart Device',
  description: 'Restart one device',
  commandType: 'RESTART_DEVICE',
  params: {
    notifyUser: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: 'Ask the person at a Mac to restart instead of restarting at once',
    },
  },
  options: (params) => ({ notifyUser: params.notifyUser }),
})
