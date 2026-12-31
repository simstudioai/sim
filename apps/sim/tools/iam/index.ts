export * from '@/tools/iam/types'

import { addUserToGroupTool } from '@/tools/iam/add_user_to_group'
import { attachRolePolicyTool } from '@/tools/iam/attach_role_policy'
import { attachUserPolicyTool } from '@/tools/iam/attach_user_policy'
import { createAccessKeyTool } from '@/tools/iam/create_access_key'
import { createRoleTool } from '@/tools/iam/create_role'
import { createUserTool } from '@/tools/iam/create_user'
import { deactivateMfaDeviceTool } from '@/tools/iam/deactivate_mfa_device'
import { deleteAccessKeyTool } from '@/tools/iam/delete_access_key'
import { deleteLoginProfileTool } from '@/tools/iam/delete_login_profile'
import { deleteRoleTool } from '@/tools/iam/delete_role'
import { deleteServiceSpecificCredentialTool } from '@/tools/iam/delete_service_specific_credential'
import { deleteSigningCertificateTool } from '@/tools/iam/delete_signing_certificate'
import { deleteSshPublicKeyTool } from '@/tools/iam/delete_ssh_public_key'
import { deleteUserTool } from '@/tools/iam/delete_user'
import { deleteUserPermissionsBoundaryTool } from '@/tools/iam/delete_user_permissions_boundary'
import { deleteUserPolicyTool } from '@/tools/iam/delete_user_policy'
import { deleteVirtualMfaDeviceTool } from '@/tools/iam/delete_virtual_mfa_device'
import { detachRolePolicyTool } from '@/tools/iam/detach_role_policy'
import { detachUserPolicyTool } from '@/tools/iam/detach_user_policy'
import { getAccessKeyLastUsedTool } from '@/tools/iam/get_access_key_last_used'
import { getPolicyTool } from '@/tools/iam/get_policy'
import { getRoleTool } from '@/tools/iam/get_role'
import { getUserTool } from '@/tools/iam/get_user'
import { listAccessKeysTool } from '@/tools/iam/list_access_keys'
import { listAttachedRolePoliciesTool } from '@/tools/iam/list_attached_role_policies'
import { listAttachedUserPoliciesTool } from '@/tools/iam/list_attached_user_policies'
import { listGroupsTool } from '@/tools/iam/list_groups'
import { listGroupsForUserTool } from '@/tools/iam/list_groups_for_user'
import { listMfaDevicesTool } from '@/tools/iam/list_mfa_devices'
import { listPoliciesTool } from '@/tools/iam/list_policies'
import { listRolesTool } from '@/tools/iam/list_roles'
import { listServiceSpecificCredentialsTool } from '@/tools/iam/list_service_specific_credentials'
import { listSigningCertificatesTool } from '@/tools/iam/list_signing_certificates'
import { listSshPublicKeysTool } from '@/tools/iam/list_ssh_public_keys'
import { listUserPoliciesTool } from '@/tools/iam/list_user_policies'
import { listUsersTool } from '@/tools/iam/list_users'
import { listVirtualMfaDevicesTool } from '@/tools/iam/list_virtual_mfa_devices'
import { removeUserFromGroupTool } from '@/tools/iam/remove_user_from_group'
import { simulatePrincipalPolicyTool } from '@/tools/iam/simulate_principal_policy'
import { updateAccessKeyTool } from '@/tools/iam/update_access_key'

export const iamListUsersTool = listUsersTool
export const iamGetUserTool = getUserTool
export const iamCreateUserTool = createUserTool
export const iamDeleteUserTool = deleteUserTool
export const iamListRolesTool = listRolesTool
export const iamGetRoleTool = getRoleTool
export const iamCreateRoleTool = createRoleTool
export const iamDeleteRoleTool = deleteRoleTool
export const iamAttachUserPolicyTool = attachUserPolicyTool
export const iamDetachUserPolicyTool = detachUserPolicyTool
export const iamAttachRolePolicyTool = attachRolePolicyTool
export const iamDetachRolePolicyTool = detachRolePolicyTool
export const iamListPoliciesTool = listPoliciesTool
export const iamGetPolicyTool = getPolicyTool
export const iamCreateAccessKeyTool = createAccessKeyTool
export const iamDeleteAccessKeyTool = deleteAccessKeyTool
export const iamListAccessKeysTool = listAccessKeysTool
export const iamUpdateAccessKeyTool = updateAccessKeyTool
export const iamListGroupsTool = listGroupsTool
export const iamAddUserToGroupTool = addUserToGroupTool
export const iamRemoveUserFromGroupTool = removeUserFromGroupTool
export const iamListAttachedRolePoliciesTool = listAttachedRolePoliciesTool
export const iamListAttachedUserPoliciesTool = listAttachedUserPoliciesTool
export const iamSimulatePrincipalPolicyTool = simulatePrincipalPolicyTool
export const iamDeactivateMfaDeviceTool = deactivateMfaDeviceTool
export const iamDeleteLoginProfileTool = deleteLoginProfileTool
export const iamDeleteServiceSpecificCredentialTool = deleteServiceSpecificCredentialTool
export const iamDeleteSigningCertificateTool = deleteSigningCertificateTool
export const iamDeleteSshPublicKeyTool = deleteSshPublicKeyTool
export const iamDeleteUserPolicyTool = deleteUserPolicyTool
export const iamDeleteVirtualMfaDeviceTool = deleteVirtualMfaDeviceTool
export const iamGetAccessKeyLastUsedTool = getAccessKeyLastUsedTool
export const iamListGroupsForUserTool = listGroupsForUserTool
export const iamListMfaDevicesTool = listMfaDevicesTool
export const iamListServiceSpecificCredentialsTool = listServiceSpecificCredentialsTool
export const iamListSigningCertificatesTool = listSigningCertificatesTool
export const iamListSshPublicKeysTool = listSshPublicKeysTool
export const iamListUserPoliciesTool = listUserPoliciesTool
export const iamDeleteUserPermissionsBoundaryTool = deleteUserPermissionsBoundaryTool
export const iamListVirtualMfaDevicesTool = listVirtualMfaDevicesTool
