import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruDeviceParams } from '@/tools/iru/types'

export const iruRenewMdmProfileTool = createIruDeviceActionTool<IruDeviceParams>({
  id: 'iru_renew_mdm_profile',
  name: 'Iru Renew MDM Profile',
  description:
    'Reinstall the existing root MDM profile on one Apple device. Its configurations, apps, and other profiles are not affected.',
  action: 'renewmdmprofile',
})
