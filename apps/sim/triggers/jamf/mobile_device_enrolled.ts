import { JamfIcon } from '@/components/icons'
import {
  buildJamfExtraFields,
  buildJamfOutputs,
  jamfSetupInstructions,
  jamfTriggerOptions,
} from '@/triggers/jamf/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const jamfMobileDeviceEnrolledTrigger: TriggerConfig = {
  id: 'jamf_mobile_device_enrolled',
  name: 'Jamf Pro Mobile Device Enrolled',
  provider: 'jamf',
  description: 'Trigger workflow when a mobile device enrolls or re-enrolls',
  version: '1.0.0',
  icon: JamfIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'jamf_mobile_device_enrolled',
    triggerOptions: jamfTriggerOptions,
    setupInstructions: jamfSetupInstructions('MobileDeviceEnrolled'),
    extraFields: buildJamfExtraFields('jamf_mobile_device_enrolled'),
  }),

  outputs: buildJamfOutputs('device'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
