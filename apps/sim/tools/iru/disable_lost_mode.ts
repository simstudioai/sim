import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruDeviceParams } from '@/tools/iru/types'

export const iruDisableLostModeTool = createIruDeviceActionTool<IruDeviceParams>({
  id: 'iru_disable_lost_mode',
  name: 'Iru Disable Lost Mode',
  description:
    'Turn off Lost Mode on one iPhone or iPad, making the device usable again by whoever has it.',
  action: 'disablelostmode',
})
