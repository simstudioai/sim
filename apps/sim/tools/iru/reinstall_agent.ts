import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruDeviceParams } from '@/tools/iru/types'

export const iruReinstallAgentTool = createIruDeviceActionTool<IruDeviceParams>({
  id: 'iru_reinstall_agent',
  name: 'Iru Reinstall Agent',
  description: 'Reinstall the Iru agent on one Mac.',
  action: 'reinstallagent',
})
