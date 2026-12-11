import { JamfIcon } from '@/components/icons'
import {
  buildJamfExtraFields,
  buildJamfOutputs,
  jamfSetupInstructions,
  jamfTriggerOptions,
} from '@/triggers/jamf/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const jamfMobileDeviceCommandCompletedTrigger: TriggerConfig = {
  id: 'jamf_mobile_device_command_completed',
  name: 'Jamf Pro Mobile Device Command Completed',
  provider: 'jamf',
  description:
    'Trigger workflow when a command finishes on a mobile device, whether it succeeds or fails',
  version: '1.0.0',
  icon: JamfIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'jamf_mobile_device_command_completed',
    triggerOptions: jamfTriggerOptions,
    setupInstructions: jamfSetupInstructions('MobileDeviceCommandCompleted'),
    extraFields: buildJamfExtraFields('jamf_mobile_device_command_completed'),
  }),

  outputs: buildJamfOutputs('command'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
