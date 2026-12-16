import { createJamfMdmCommandTool } from '@/tools/jamf/builders'
import type { JamfMdmCommandParams } from '@/tools/jamf/types'

export const jamfDisableLostModeTool = createJamfMdmCommandTool<JamfMdmCommandParams>({
  id: 'jamf_disable_lost_mode',
  name: 'Jamf Disable Lost Mode',
  description: 'Take one device out of Lost Mode',
  commandType: 'DISABLE_LOST_MODE',
})
