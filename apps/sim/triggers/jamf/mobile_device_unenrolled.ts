import { JamfIcon } from '@/components/icons'
import {
  buildJamfExtraFields,
  buildJamfOutputs,
  jamfSetupInstructions,
  jamfTriggerOptions,
} from '@/triggers/jamf/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const jamfMobileDeviceUnenrolledTrigger: TriggerConfig = {
  id: 'jamf_mobile_device_unenrolled',
  name: 'Jamf Pro Mobile Device Unenrolled',
  provider: 'jamf',
  description: 'Trigger workflow when a mobile device stops being managed',
  version: '1.0.0',
  icon: JamfIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'jamf_mobile_device_unenrolled',
    triggerOptions: jamfTriggerOptions,
    setupInstructions: jamfSetupInstructions('MobileDeviceUnEnrolled'),
    extraFields: buildJamfExtraFields('jamf_mobile_device_unenrolled'),
  }),

  outputs: buildJamfOutputs('device'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
