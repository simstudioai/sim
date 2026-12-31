import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruSetDeviceNameParams } from '@/tools/iru/types'

export const iruSetDeviceNameTool = createIruDeviceActionTool<IruSetDeviceNameParams>({
  id: 'iru_set_device_name',
  name: 'Iru Set Device Name',
  description: 'Send an MDM command that renames an Apple device in Iru.',
  action: 'setname',
  params: {
    newDeviceName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'New name for the device',
    },
  },
  body: (params) => {
    const name = params.newDeviceName?.trim()
    if (!name) throw new Error('Enter the new device name')
    return { DeviceName: name }
  },
})
