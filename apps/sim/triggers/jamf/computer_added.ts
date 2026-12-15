import { JamfIcon } from '@/components/icons'
import {
  buildJamfExtraFields,
  buildJamfOutputs,
  jamfSetupInstructions,
  jamfTriggerOptions,
} from '@/triggers/jamf/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const jamfComputerAddedTrigger: TriggerConfig = {
  id: 'jamf_computer_added',
  name: 'Jamf Pro Computer Added',
  provider: 'jamf',
  description: 'Trigger workflow when a computer enrolls for the first time',
  version: '1.0.0',
  icon: JamfIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'jamf_computer_added',
    triggerOptions: jamfTriggerOptions,
    includeDropdown: true,
    setupInstructions: jamfSetupInstructions('ComputerAdded'),
    extraFields: buildJamfExtraFields('jamf_computer_added'),
  }),

  outputs: buildJamfOutputs('device'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
