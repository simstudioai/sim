import { createJamfTrigger } from '@/triggers/jamf/utils'
import type { TriggerConfig } from '@/triggers/types'

export const jamfComputerAddedTrigger: TriggerConfig = createJamfTrigger('jamf_computer_added', {
  includeDropdown: true,
})

export const jamfComputerInventoryCompletedTrigger: TriggerConfig = createJamfTrigger(
  'jamf_computer_inventory_completed'
)

export const jamfComputerPolicyFinishedTrigger: TriggerConfig = createJamfTrigger(
  'jamf_computer_policy_finished'
)

export const jamfComputerPatchPolicyCompletedTrigger: TriggerConfig = createJamfTrigger(
  'jamf_computer_patch_policy_completed'
)

export const jamfDeviceAddedToDepTrigger: TriggerConfig = createJamfTrigger(
  'jamf_device_added_to_dep'
)

export const jamfMobileDeviceCommandCompletedTrigger: TriggerConfig = createJamfTrigger(
  'jamf_mobile_device_command_completed'
)

export const jamfMobileDeviceEnrolledTrigger: TriggerConfig = createJamfTrigger(
  'jamf_mobile_device_enrolled'
)

export const jamfMobileDeviceUnenrolledTrigger: TriggerConfig = createJamfTrigger(
  'jamf_mobile_device_unenrolled'
)

export const jamfPatchSoftwareTitleUpdatedTrigger: TriggerConfig = createJamfTrigger(
  'jamf_patch_software_title_updated'
)

export const jamfSmartGroupMembershipChangedTrigger: TriggerConfig = createJamfTrigger(
  'jamf_smart_group_membership_changed'
)

export const jamfWebhookTrigger: TriggerConfig = createJamfTrigger('jamf_webhook')
