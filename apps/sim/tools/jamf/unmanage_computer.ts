import { createJamfUnmanageTool } from '@/tools/jamf/builders'
import type { JamfUnmanageComputerParams } from '@/tools/jamf/types'

export const jamfUnmanageComputerTool = createJamfUnmanageTool<JamfUnmanageComputerParams>({
  id: 'jamf_unmanage_computer',
  name: 'Jamf Unmanage Computer',
  description: 'Remove the MDM profile from one Mac, so Jamf Pro can no longer send it commands',
  idParam: 'computerId',
  idParamDescription: 'Jamf Pro computer ID (a number)',
  idLabel: 'Computer ID',
  path: (computerId) => `/v4/computers-inventory/${computerId}/remove-mdm-profile`,
})
