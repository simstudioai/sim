import { JamfIcon } from '@/components/icons'
import {
  buildJamfExtraFields,
  buildJamfOutputs,
  jamfSetupInstructions,
  jamfTriggerOptions,
} from '@/triggers/jamf/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const jamfDeviceAddedToDepTrigger: TriggerConfig = {
  id: 'jamf_device_added_to_dep',
  name: 'Jamf Pro Device Added to Automated Device Enrollment',
  provider: 'jamf',
  description:
    'Trigger workflow when a device is assigned to your Automated Device Enrollment instance',
  version: '1.0.0',
  icon: JamfIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'jamf_device_added_to_dep',
    triggerOptions: jamfTriggerOptions,
    setupInstructions: jamfSetupInstructions('DeviceAddedToDEP'),
    extraFields: buildJamfExtraFields('jamf_device_added_to_dep'),
  }),

  outputs: buildJamfOutputs('enrollment'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
