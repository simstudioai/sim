import { createJamfMdmCommandTool } from '@/tools/jamf/builders'
import type { JamfMdmCommandParams } from '@/tools/jamf/types'

export const jamfRequestDeviceLocationTool = createJamfMdmCommandTool<JamfMdmCommandParams>({
  id: 'jamf_request_device_location',
  name: 'Jamf Request Device Location',
  description:
    'Ask an iPhone or iPad in Lost Mode for its location. Once it answers, the location is in the SECURITY section of the device record (lostModeLocation)',
  commandType: 'DEVICE_LOCATION',
})
