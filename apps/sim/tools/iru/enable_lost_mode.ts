import { filterUndefined } from '@sim/utils/object'
import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruEnableLostModeParams } from '@/tools/iru/types'

export const iruEnableLostModeTool = createIruDeviceActionTool<IruEnableLostModeParams>({
  id: 'iru_enable_lost_mode',
  name: 'Iru Enable Lost Mode',
  description:
    'Turn on Lost Mode for one supervised iPhone or iPad after a person confirms it. Nobody can use the device, and Iru tracks its location, until Lost Mode is turned off.',
  action: 'enablelostmode',
  confirm: {
    param: 'confirmEnableLostMode',
    action: 'turn on Lost Mode',
    description:
      'Explicit confirmation to make this iPhone or iPad unusable and track its location until Lost Mode is turned off',
  },
  params: {
    message: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Message shown on the Lost Mode screen',
    },
    phoneNumber: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Phone number shown on the Lost Mode screen',
    },
    footnote: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Footnote shown on the Lost Mode screen',
    },
  },
  body: (params) =>
    filterUndefined({
      Message: params.message?.trim() || undefined,
      PhoneNumber: params.phoneNumber?.trim() || undefined,
      Footnote: params.footnote?.trim() || undefined,
    }),
})
