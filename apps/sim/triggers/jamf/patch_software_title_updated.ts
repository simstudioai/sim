import { JamfIcon } from '@/components/icons'
import {
  buildJamfExtraFields,
  buildJamfOutputs,
  jamfSetupInstructions,
  jamfTriggerOptions,
} from '@/triggers/jamf/utils'
import { buildTriggerSubBlocks } from '@/triggers/subblocks'
import type { TriggerConfig } from '@/triggers/types'

export const jamfPatchSoftwareTitleUpdatedTrigger: TriggerConfig = {
  id: 'jamf_patch_software_title_updated',
  name: 'Jamf Pro Patch Software Title Updated',
  provider: 'jamf',
  description: 'Trigger workflow when a new version of a patch software title is available',
  version: '1.0.0',
  icon: JamfIcon,

  subBlocks: buildTriggerSubBlocks({
    triggerId: 'jamf_patch_software_title_updated',
    triggerOptions: jamfTriggerOptions,
    setupInstructions: jamfSetupInstructions('PatchSoftwareTitleUpdated'),
    extraFields: buildJamfExtraFields('jamf_patch_software_title_updated'),
  }),

  outputs: buildJamfOutputs('patch'),

  webhook: {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  },
}
