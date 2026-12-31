import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruDeviceParams } from '@/tools/iru/types'

export const iruCheckInDeviceTool = createIruDeviceActionTool<IruDeviceParams>({
  id: 'iru_check_in_device',
  name: 'Iru Run Daily Check-in',
  description:
    "Run an Iru device's daily check-in now: the daily MDM commands for Apple devices, or a full settings sync for Windows devices.",
  action: 'dailycheckin',
})
