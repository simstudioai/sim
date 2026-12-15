import { JamfIcon } from '@/components/icons'
import {
  buildJamfExtraFields,
  buildJamfOutputs,
  jamfSetupInstructions,
  jamfTriggerOptions,
} from '@/triggers/jamf/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const jamfSmartGroupMembershipChangedTrigger: TriggerConfig = {
  id: 'jamf_smart_group_membership_changed',
  name: 'Jamf Pro Smart Group Membership Changed',
  provider: 'jamf',
  description: 'Trigger workflow when devices join or leave a smart group',
  version: '1.0.0',
  icon: JamfIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'jamf_smart_group_membership_changed',
    triggerOptions: jamfTriggerOptions,
    setupInstructions: jamfSetupInstructions(
      'SmartGroupComputerMembershipChange or SmartGroupMobileDeviceMembershipChange'
    ),
    extraFields: buildJamfExtraFields('jamf_smart_group_membership_changed'),
  }),

  outputs: buildJamfOutputs('group'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
