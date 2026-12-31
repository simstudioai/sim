import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruDeviceParams } from '@/tools/iru/types'

export const iruSendBlankPushTool = createIruDeviceActionTool<IruDeviceParams>({
  id: 'iru_send_blank_push',
  name: 'Iru Send Blank Push',
  description:
    'Send a blank push to an Apple device in Iru, prompting it to check in with MDM and pick up pending commands.',
  action: 'blankpush',
})
