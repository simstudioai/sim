import { createOktaTrigger } from '@/triggers/okta/utils'
import type { TriggerConfig } from '@/triggers/types'

export const oktaUserActivatedTrigger: TriggerConfig = createOktaTrigger('okta_user_activated')

export const oktaUserAddedToGroupTrigger: TriggerConfig = createOktaTrigger(
  'okta_user_added_to_group'
)

export const oktaUserAppAssignmentUpdatedTrigger: TriggerConfig = createOktaTrigger(
  'okta_user_app_assignment_updated'
)

export const oktaUserAssignedToAppTrigger: TriggerConfig = createOktaTrigger(
  'okta_user_assigned_to_app'
)

export const oktaUserCreatedTrigger: TriggerConfig = createOktaTrigger('okta_user_created', {
  includeDropdown: true,
})

export const oktaUserDeactivatedTrigger: TriggerConfig = createOktaTrigger('okta_user_deactivated')

export const oktaUserDeletionInitiatedTrigger: TriggerConfig = createOktaTrigger(
  'okta_user_deletion_initiated'
)

export const oktaUserLockedTrigger: TriggerConfig = createOktaTrigger('okta_user_locked')

export const oktaUserPasswordResetTrigger: TriggerConfig = createOktaTrigger(
  'okta_user_password_reset'
)

export const oktaUserPasswordUpdatedTrigger: TriggerConfig = createOktaTrigger(
  'okta_user_password_updated'
)

export const oktaUserProfileUpdatedTrigger: TriggerConfig = createOktaTrigger(
  'okta_user_profile_updated'
)

export const oktaUserReactivatedTrigger: TriggerConfig = createOktaTrigger('okta_user_reactivated')

export const oktaUserRemovedFromGroupTrigger: TriggerConfig = createOktaTrigger(
  'okta_user_removed_from_group'
)

export const oktaUserSuspendedTrigger: TriggerConfig = createOktaTrigger('okta_user_suspended')

export const oktaUserUnassignedFromAppTrigger: TriggerConfig = createOktaTrigger(
  'okta_user_unassigned_from_app'
)

export const oktaUserUnlockedTrigger: TriggerConfig = createOktaTrigger('okta_user_unlocked')

export const oktaUserUnlockedByAdminTrigger: TriggerConfig = createOktaTrigger(
  'okta_user_unlocked_by_admin'
)

export const oktaUserUnsuspendedTrigger: TriggerConfig = createOktaTrigger('okta_user_unsuspended')

export const oktaWebhookTrigger: TriggerConfig = createOktaTrigger('okta_webhook')
