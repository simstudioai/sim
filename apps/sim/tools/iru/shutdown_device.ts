import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruDeviceParams } from '@/tools/iru/types'

export const iruShutdownDeviceTool = createIruDeviceActionTool<IruDeviceParams>({
  id: 'iru_shutdown_device',
  name: 'Iru Shut Down Device',
  description: 'Shut down one iPhone, iPad, or Mac, interrupting whoever is using it.',
  action: 'shutdown',
})
