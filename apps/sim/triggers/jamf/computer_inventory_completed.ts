import { JamfIcon } from '@/components/icons'
import {
  buildJamfExtraFields,
  buildJamfOutputs,
  jamfSetupInstructions,
  jamfTriggerOptions,
} from '@/triggers/jamf/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const jamfComputerInventoryCompletedTrigger: TriggerConfig = {
  id: 'jamf_computer_inventory_completed',
  name: 'Jamf Pro Computer Inventory Completed',
  provider: 'jamf',
  description: 'Trigger workflow when a computer submits inventory',
  version: '1.0.0',
  icon: JamfIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'jamf_computer_inventory_completed',
    triggerOptions: jamfTriggerOptions,
    setupInstructions: jamfSetupInstructions('ComputerInventoryCompleted'),
    extraFields: buildJamfExtraFields('jamf_computer_inventory_completed'),
  }),

  outputs: buildJamfOutputs('device'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
