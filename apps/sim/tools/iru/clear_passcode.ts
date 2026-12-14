import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruClearPasscodeParams } from '@/tools/iru/types'

export const iruClearPasscodeTool = createIruDeviceActionTool<IruClearPasscodeParams>({
  id: 'iru_clear_passcode',
  name: 'Iru Clear Passcode',
  description: 'Remove the passcode from one iPhone or iPad after a person confirms it.',
  action: 'clearpasscode',
  confirm: {
    param: 'confirmClearPasscode',
    action: 'clear the passcode on this device',
    description: 'Explicit confirmation to remove the passcode from this iPhone or iPad',
  },
})
