import { toBooleanFromInput } from '@sim/utils/coerce'
import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruEraseDeviceParams } from '@/tools/iru/types'

export const iruEraseDeviceTool = createIruDeviceActionTool<IruEraseDeviceParams>({
  id: 'iru_erase_device',
  name: 'Iru Erase Device',
  description:
    'Permanently erase all data and settings on one device. This cannot be undone. An eSIM cellular plan on an iPhone or iPad is kept only when Preserve Data Plan is on.',
  action: 'erase',
  params: {
    preserveDataPlan: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'On an iPhone or iPad with an eSIM, keep its cellular data plan',
    },
    disallowProximitySetup: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'On an iPhone or iPad, turn off Proximity Setup when it restarts and skip that Setup Assistant pane',
    },
  },
  body: (params) => ({
    ...(toBooleanFromInput(params.preserveDataPlan) ? { PreserveDataPlan: true } : {}),
    ...(toBooleanFromInput(params.disallowProximitySetup) ? { DisallowProximitySetup: true } : {}),
  }),
})
