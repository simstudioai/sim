import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruDisableLostModeParams } from '@/tools/iru/types'

export const iruDisableLostModeTool = createIruDeviceActionTool<IruDisableLostModeParams>({
  id: 'iru_disable_lost_mode',
  name: 'Iru Disable Lost Mode',
  description:
    'Turn off Lost Mode on one iPhone or iPad after a person confirms it, making the device usable again.',
  action: 'disablelostmode',
  confirm: {
    param: 'confirmDisableLostMode',
    action: 'turn off Lost Mode',
    description:
      'Explicit confirmation to turn off Lost Mode, making this iPhone or iPad usable again by whoever has it',
  },
})
