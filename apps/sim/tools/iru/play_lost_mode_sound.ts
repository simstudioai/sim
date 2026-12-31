import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruDeviceParams } from '@/tools/iru/types'

export const iruPlayLostModeSoundTool = createIruDeviceActionTool<IruDeviceParams>({
  id: 'iru_play_lost_mode_sound',
  name: 'Iru Play Lost Mode Sound',
  description:
    'Play the Lost Mode sound on one iPhone or iPad that is in Lost Mode. It plays for 2 minutes, even in silent mode; pressing any side button stops it.',
  action: 'playlostmodesound',
})
