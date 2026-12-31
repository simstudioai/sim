import { createJamfUnmanageTool } from '@/tools/jamf/builders'
import type { JamfUnmanageMobileDeviceParams } from '@/tools/jamf/types'

export const jamfUnmanageMobileDeviceTool = createJamfUnmanageTool<JamfUnmanageMobileDeviceParams>({
  id: 'jamf_unmanage_mobile_device',
  name: 'Jamf Unmanage Mobile Device',
  description: 'Stop managing one mobile device, removing its profiles and managed apps',
  idParam: 'mobileDeviceId',
  idParamDescription: 'Jamf Pro mobile device ID (a number)',
  idLabel: 'Mobile device ID',
  path: (mobileDeviceId) => `/v2/mobile-devices/${mobileDeviceId}/unmanage`,
})
