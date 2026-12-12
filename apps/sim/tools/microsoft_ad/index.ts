import { addDirectoryRoleMemberTool } from '@/tools/microsoft_ad/add_directory_role_member'
import { addGroupMemberTool } from '@/tools/microsoft_ad/add_group_member'
import { addGroupOwnerTool } from '@/tools/microsoft_ad/add_group_owner'
import { addUserAppRoleAssignmentTool } from '@/tools/microsoft_ad/add_user_app_role_assignment'
import { assignGroupLicenseTool } from '@/tools/microsoft_ad/assign_group_license'
import { assignLicenseTool } from '@/tools/microsoft_ad/assign_license'
import { confirmUserCompromisedTool } from '@/tools/microsoft_ad/confirm_user_compromised'
import { createGroupTool } from '@/tools/microsoft_ad/create_group'
import { createRoleAssignmentTool } from '@/tools/microsoft_ad/create_role_assignment'
import { createTemporaryAccessPassTool } from '@/tools/microsoft_ad/create_temporary_access_pass'
import { createUserTool } from '@/tools/microsoft_ad/create_user'
import { deleteGroupTool } from '@/tools/microsoft_ad/delete_group'
import { deleteRoleAssignmentTool } from '@/tools/microsoft_ad/delete_role_assignment'
import { deleteUserTool } from '@/tools/microsoft_ad/delete_user'
import { dismissUserRiskTool } from '@/tools/microsoft_ad/dismiss_user_risk'
import { getConditionalAccessPolicyTool } from '@/tools/microsoft_ad/get_conditional_access_policy'
import { getDeviceTool } from '@/tools/microsoft_ad/get_device'
import { getGroupTool } from '@/tools/microsoft_ad/get_group'
import { getUserTool } from '@/tools/microsoft_ad/get_user'
import { inviteGuestTool } from '@/tools/microsoft_ad/invite_guest'
import { listAuthenticationMethodsTool } from '@/tools/microsoft_ad/list_authentication_methods'
import { listConditionalAccessPoliciesTool } from '@/tools/microsoft_ad/list_conditional_access_policies'
import { listDeletedItemsTool } from '@/tools/microsoft_ad/list_deleted_items'
import { listDevicesTool } from '@/tools/microsoft_ad/list_devices'
import { listDirectReportsTool } from '@/tools/microsoft_ad/list_direct_reports'
import { listDirectoryAuditsTool } from '@/tools/microsoft_ad/list_directory_audits'
import { listDirectoryRoleMembersTool } from '@/tools/microsoft_ad/list_directory_role_members'
import { listDirectoryRolesTool } from '@/tools/microsoft_ad/list_directory_roles'
import { listGroupMembersTool } from '@/tools/microsoft_ad/list_group_members'
import { listGroupOwnersTool } from '@/tools/microsoft_ad/list_group_owners'
import { listGroupsTool } from '@/tools/microsoft_ad/list_groups'
import { listRiskyUsersTool } from '@/tools/microsoft_ad/list_risky_users'
import { listRoleAssignmentsTool } from '@/tools/microsoft_ad/list_role_assignments'
import { listRoleDefinitionsTool } from '@/tools/microsoft_ad/list_role_definitions'
import { listServicePrincipalAppRoleAssignmentsTool } from '@/tools/microsoft_ad/list_service_principal_app_role_assignments'
import { listServicePrincipalsTool } from '@/tools/microsoft_ad/list_service_principals'
import { listSignInsTool } from '@/tools/microsoft_ad/list_sign_ins'
import { listSubscribedSkusTool } from '@/tools/microsoft_ad/list_subscribed_skus'
import { listUserAppRoleAssignmentsTool } from '@/tools/microsoft_ad/list_user_app_role_assignments'
import { listUserDevicesTool } from '@/tools/microsoft_ad/list_user_devices'
import { listUserLicensesTool } from '@/tools/microsoft_ad/list_user_licenses'
import { listUserMembershipsTool } from '@/tools/microsoft_ad/list_user_memberships'
import { listUsersTool } from '@/tools/microsoft_ad/list_users'
import { removeDirectoryRoleMemberTool } from '@/tools/microsoft_ad/remove_directory_role_member'
import { removeGroupMemberTool } from '@/tools/microsoft_ad/remove_group_member'
import { removeGroupOwnerTool } from '@/tools/microsoft_ad/remove_group_owner'
import { removeManagerTool } from '@/tools/microsoft_ad/remove_manager'
import { removeUserAppRoleAssignmentTool } from '@/tools/microsoft_ad/remove_user_app_role_assignment'
import { reprocessLicenseAssignmentTool } from '@/tools/microsoft_ad/reprocess_license_assignment'
import { resetPasswordTool } from '@/tools/microsoft_ad/reset_password'
import { restoreDeletedItemTool } from '@/tools/microsoft_ad/restore_deleted_item'
import { revokeSignInSessionsTool } from '@/tools/microsoft_ad/revoke_sign_in_sessions'
import { setManagerTool } from '@/tools/microsoft_ad/set_manager'
import { setPasswordTool } from '@/tools/microsoft_ad/set_password'
import { updateGroupTool } from '@/tools/microsoft_ad/update_group'
import { updateUserTool } from '@/tools/microsoft_ad/update_user'

export const microsoftAdListUsersTool = listUsersTool
export const microsoftAdGetUserTool = getUserTool
export const microsoftAdCreateUserTool = createUserTool
export const microsoftAdUpdateUserTool = updateUserTool
export const microsoftAdDeleteUserTool = deleteUserTool
export const microsoftAdListGroupsTool = listGroupsTool
export const microsoftAdGetGroupTool = getGroupTool
export const microsoftAdCreateGroupTool = createGroupTool
export const microsoftAdUpdateGroupTool = updateGroupTool
export const microsoftAdDeleteGroupTool = deleteGroupTool
export const microsoftAdListGroupMembersTool = listGroupMembersTool
export const microsoftAdListUserMembershipsTool = listUserMembershipsTool
export const microsoftAdAddGroupMemberTool = addGroupMemberTool
export const microsoftAdRemoveGroupMemberTool = removeGroupMemberTool
export const microsoftAdAssignLicenseTool = assignLicenseTool
export const microsoftAdListUserLicensesTool = listUserLicensesTool
export const microsoftAdListSubscribedSkusTool = listSubscribedSkusTool
export const microsoftAdRevokeSignInSessionsTool = revokeSignInSessionsTool
export const microsoftAdSetPasswordTool = setPasswordTool
export const microsoftAdResetPasswordTool = resetPasswordTool
export const microsoftAdListAuthenticationMethodsTool = listAuthenticationMethodsTool
export const microsoftAdListSignInsTool = listSignInsTool
export const microsoftAdListDirectoryAuditsTool = listDirectoryAuditsTool
export const microsoftAdListUserAppRoleAssignmentsTool = listUserAppRoleAssignmentsTool
export const microsoftAdAddUserAppRoleAssignmentTool = addUserAppRoleAssignmentTool
export const microsoftAdRemoveUserAppRoleAssignmentTool = removeUserAppRoleAssignmentTool
export const microsoftAdListServicePrincipalsTool = listServicePrincipalsTool
export const microsoftAdListServicePrincipalAppRoleAssignmentsTool =
  listServicePrincipalAppRoleAssignmentsTool
export const microsoftAdListDirectoryRolesTool = listDirectoryRolesTool
export const microsoftAdListDirectoryRoleMembersTool = listDirectoryRoleMembersTool
export const microsoftAdAddDirectoryRoleMemberTool = addDirectoryRoleMemberTool
export const microsoftAdRemoveDirectoryRoleMemberTool = removeDirectoryRoleMemberTool
export const microsoftAdListDevicesTool = listDevicesTool
export const microsoftAdGetDeviceTool = getDeviceTool
export const microsoftAdListUserDevicesTool = listUserDevicesTool
export const microsoftAdListConditionalAccessPoliciesTool = listConditionalAccessPoliciesTool
export const microsoftAdGetConditionalAccessPolicyTool = getConditionalAccessPolicyTool
export const microsoftAdAddGroupOwnerTool = addGroupOwnerTool
export const microsoftAdAssignGroupLicenseTool = assignGroupLicenseTool
export const microsoftAdCreateRoleAssignmentTool = createRoleAssignmentTool
export const microsoftAdCreateTemporaryAccessPassTool = createTemporaryAccessPassTool
export const microsoftAdDeleteRoleAssignmentTool = deleteRoleAssignmentTool
export const microsoftAdInviteGuestTool = inviteGuestTool
export const microsoftAdListDeletedItemsTool = listDeletedItemsTool
export const microsoftAdListDirectReportsTool = listDirectReportsTool
export const microsoftAdListGroupOwnersTool = listGroupOwnersTool
export const microsoftAdListRoleAssignmentsTool = listRoleAssignmentsTool
export const microsoftAdListRoleDefinitionsTool = listRoleDefinitionsTool
export const microsoftAdRemoveGroupOwnerTool = removeGroupOwnerTool
export const microsoftAdRemoveManagerTool = removeManagerTool
export const microsoftAdReprocessLicenseAssignmentTool = reprocessLicenseAssignmentTool
export const microsoftAdRestoreDeletedItemTool = restoreDeletedItemTool
export const microsoftAdSetManagerTool = setManagerTool
export const microsoftAdConfirmUserCompromisedTool = confirmUserCompromisedTool
export const microsoftAdDismissUserRiskTool = dismissUserRiskTool
export const microsoftAdListRiskyUsersTool = listRiskyUsersTool
