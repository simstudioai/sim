import { createJamfMdmCommandTool } from '@/tools/jamf/builders'
import type { JamfMdmCommandParams } from '@/tools/jamf/types'

export const jamfPlayLostModeSoundTool = createJamfMdmCommandTool<JamfMdmCommandParams>({
  id: 'jamf_play_lost_mode_sound',
  name: 'Jamf Play Lost Mode Sound',
  description: 'Play a sound on an iPhone or iPad in Lost Mode, to help find it nearby',
  commandType: 'PLAY_LOST_MODE_SOUND',
})
