import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruDeviceParams } from '@/tools/iru/types'

export const iruClearPasscodeTool = createIruDeviceActionTool<IruDeviceParams>({
  id: 'iru_clear_passcode',
  name: 'Iru Clear Passcode',
  description: 'Remove the passcode from one iPhone or iPad.',
  action: 'clearpasscode',
})
