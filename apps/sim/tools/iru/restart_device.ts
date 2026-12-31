import { toBooleanFromInput } from '@sim/utils/coerce'
import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruRestartDeviceParams } from '@/tools/iru/types'

export const iruRestartDeviceTool = createIruDeviceActionTool<IruRestartDeviceParams>({
  id: 'iru_restart_device',
  name: 'Iru Restart Device',
  description:
    'Restart one iPhone, iPad, Apple TV, or Mac, interrupting whoever is using it unless the person at a Mac is only asked to restart.',
  action: 'restart',
  params: {
    notifyUser: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'On macOS 11.3 or later, ask the person at the Mac to restart when convenient instead of restarting at once; they can dismiss it. A Mac at the login window with nobody signed in restarts at once',
    },
    rebuildKernelCache: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'On macOS 11 or later, rebuild the kernel cache during the restart',
    },
  },
  body: (params) => ({
    ...(toBooleanFromInput(params.notifyUser) ? { NotifyUser: true } : {}),
    ...(toBooleanFromInput(params.rebuildKernelCache) ? { RebuildKernelCache: true } : {}),
  }),
})
