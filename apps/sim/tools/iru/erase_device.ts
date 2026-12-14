import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruEraseDeviceParams } from '@/tools/iru/types'

export const iruEraseDeviceTool = createIruDeviceActionTool<IruEraseDeviceParams>({
  id: 'iru_erase_device',
  name: 'Iru Erase Device',
  description:
    'Permanently erase all data and settings on one device after a person confirms it. This cannot be undone, and an eSIM cellular plan may be removed too. An Intel Mac without a T2 chip then needs a PIN, which Iru shows on the device record. A locked Apple device cannot be erased.',
  action: 'erase',
  confirm: {
    param: 'confirmErase',
    action: 'erase this device',
    description:
      'Explicit confirmation to permanently erase all data and settings on this device. This cannot be undone',
  },
})
