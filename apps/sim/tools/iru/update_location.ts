import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruDeviceParams } from '@/tools/iru/types'

export const iruUpdateLocationTool = createIruDeviceActionTool<IruDeviceParams>({
  id: 'iru_update_location',
  name: 'Iru Update Location',
  description:
    'Ask one iPhone or iPad that is in Lost Mode to report its location to Iru. The Iru API does not return the location.',
  action: 'updatelocation',
})
