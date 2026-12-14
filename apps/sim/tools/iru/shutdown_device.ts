import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruShutdownDeviceParams } from '@/tools/iru/types'

export const iruShutdownDeviceTool = createIruDeviceActionTool<IruShutdownDeviceParams>({
  id: 'iru_shutdown_device',
  name: 'Iru Shut Down Device',
  description: 'Shut down one iPhone, iPad, or Mac after a person confirms it.',
  action: 'shutdown',
  confirm: {
    param: 'confirmShutdown',
    action: 'shut down this device',
    description: 'Explicit confirmation to shut down this device, interrupting whoever is using it',
  },
})
