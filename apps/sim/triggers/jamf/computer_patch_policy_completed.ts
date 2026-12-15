import { JamfIcon } from '@/components/icons'
import {
  buildJamfExtraFields,
  buildJamfOutputs,
  jamfSetupInstructions,
  jamfTriggerOptions,
} from '@/triggers/jamf/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const jamfComputerPatchPolicyCompletedTrigger: TriggerConfig = {
  id: 'jamf_computer_patch_policy_completed',
  name: 'Jamf Pro Computer Patch Policy Completed',
  provider: 'jamf',
  description:
    'Trigger workflow when a patch policy finishes on a computer, whether the patch installed or not',
  version: '1.0.0',
  icon: JamfIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'jamf_computer_patch_policy_completed',
    triggerOptions: jamfTriggerOptions,
    setupInstructions: jamfSetupInstructions('ComputerPatchPolicyCompleted'),
    extraFields: buildJamfExtraFields('jamf_computer_patch_policy_completed'),
  }),

  outputs: buildJamfOutputs('patchPolicy'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
