import { createJamfMdmCommandTool } from '@/tools/jamf/builders'
import type { JamfMdmCommandParams } from '@/tools/jamf/types'

export const jamfShutDownDeviceTool = createJamfMdmCommandTool<JamfMdmCommandParams>({
  id: 'jamf_shut_down_device',
  name: 'Jamf Shut Down Device',
  description:
    'Shut down one Mac, or one supervised iPhone or iPad, at once. Anyone using it loses unsaved work',
  commandType: 'SHUT_DOWN_DEVICE',
})
