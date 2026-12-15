import { JamfIcon } from '@/components/icons'
import {
  buildJamfExtraFields,
  buildJamfOutputs,
  jamfSetupInstructions,
  jamfTriggerOptions,
} from '@/triggers/jamf/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const jamfComputerPolicyFinishedTrigger: TriggerConfig = {
  id: 'jamf_computer_policy_finished',
  name: 'Jamf Pro Computer Policy Finished',
  provider: 'jamf',
  description: 'Trigger workflow when a policy runs on a computer, whether it succeeds or fails',
  version: '1.0.0',
  icon: JamfIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'jamf_computer_policy_finished',
    triggerOptions: jamfTriggerOptions,
    setupInstructions: jamfSetupInstructions('ComputerPolicyFinished'),
    extraFields: buildJamfExtraFields('jamf_computer_policy_finished'),
  }),

  outputs: buildJamfOutputs('policy'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
