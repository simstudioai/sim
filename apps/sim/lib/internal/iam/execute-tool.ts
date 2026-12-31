import { awsIamAddUserToGroupContract } from '@/lib/api/contracts/tools/aws/iam-add-user-to-group'
import { awsIamAttachRolePolicyContract } from '@/lib/api/contracts/tools/aws/iam-attach-role-policy'
import { awsIamAttachUserPolicyContract } from '@/lib/api/contracts/tools/aws/iam-attach-user-policy'
import { awsIamCreateAccessKeyContract } from '@/lib/api/contracts/tools/aws/iam-create-access-key'
import { awsIamCreateRoleContract } from '@/lib/api/contracts/tools/aws/iam-create-role'
import { awsIamCreateUserContract } from '@/lib/api/contracts/tools/aws/iam-create-user'
import { awsIamDeactivateMfaDeviceContract } from '@/lib/api/contracts/tools/aws/iam-deactivate-mfa-device'
import { awsIamDeleteAccessKeyContract } from '@/lib/api/contracts/tools/aws/iam-delete-access-key'
import { awsIamDeleteLoginProfileContract } from '@/lib/api/contracts/tools/aws/iam-delete-login-profile'
import { awsIamDeleteRoleContract } from '@/lib/api/contracts/tools/aws/iam-delete-role'
import { awsIamDeleteServiceSpecificCredentialContract } from '@/lib/api/contracts/tools/aws/iam-delete-service-specific-credential'
import { awsIamDeleteSigningCertificateContract } from '@/lib/api/contracts/tools/aws/iam-delete-signing-certificate'
import { awsIamDeleteSshPublicKeyContract } from '@/lib/api/contracts/tools/aws/iam-delete-ssh-public-key'
import { awsIamDeleteUserContract } from '@/lib/api/contracts/tools/aws/iam-delete-user'
import { awsIamDeleteUserPermissionsBoundaryContract } from '@/lib/api/contracts/tools/aws/iam-delete-user-permissions-boundary'
import { awsIamDeleteUserPolicyContract } from '@/lib/api/contracts/tools/aws/iam-delete-user-policy'
import { awsIamDeleteVirtualMfaDeviceContract } from '@/lib/api/contracts/tools/aws/iam-delete-virtual-mfa-device'
import { awsIamDetachRolePolicyContract } from '@/lib/api/contracts/tools/aws/iam-detach-role-policy'
import { awsIamDetachUserPolicyContract } from '@/lib/api/contracts/tools/aws/iam-detach-user-policy'
import { awsIamGetAccessKeyLastUsedContract } from '@/lib/api/contracts/tools/aws/iam-get-access-key-last-used'
import { awsIamGetPolicyContract } from '@/lib/api/contracts/tools/aws/iam-get-policy'
import { awsIamGetRoleContract } from '@/lib/api/contracts/tools/aws/iam-get-role'
import { awsIamGetUserContract } from '@/lib/api/contracts/tools/aws/iam-get-user'
import { awsIamListAccessKeysContract } from '@/lib/api/contracts/tools/aws/iam-list-access-keys'
import { awsIamListAttachedRolePoliciesContract } from '@/lib/api/contracts/tools/aws/iam-list-attached-role-policies'
import { awsIamListAttachedUserPoliciesContract } from '@/lib/api/contracts/tools/aws/iam-list-attached-user-policies'
import { awsIamListGroupsContract } from '@/lib/api/contracts/tools/aws/iam-list-groups'
import { awsIamListGroupsForUserContract } from '@/lib/api/contracts/tools/aws/iam-list-groups-for-user'
import { awsIamListMfaDevicesContract } from '@/lib/api/contracts/tools/aws/iam-list-mfa-devices'
import { awsIamListPoliciesContract } from '@/lib/api/contracts/tools/aws/iam-list-policies'
import { awsIamListRolesContract } from '@/lib/api/contracts/tools/aws/iam-list-roles'
import { awsIamListServiceSpecificCredentialsContract } from '@/lib/api/contracts/tools/aws/iam-list-service-specific-credentials'
import { awsIamListSigningCertificatesContract } from '@/lib/api/contracts/tools/aws/iam-list-signing-certificates'
import { awsIamListSshPublicKeysContract } from '@/lib/api/contracts/tools/aws/iam-list-ssh-public-keys'
import { awsIamListUserPoliciesContract } from '@/lib/api/contracts/tools/aws/iam-list-user-policies'
import { awsIamListUsersContract } from '@/lib/api/contracts/tools/aws/iam-list-users'
import { awsIamListVirtualMfaDevicesContract } from '@/lib/api/contracts/tools/aws/iam-list-virtual-mfa-devices'
import { awsIamRemoveUserFromGroupContract } from '@/lib/api/contracts/tools/aws/iam-remove-user-from-group'
import { awsIamSimulatePrincipalPolicyContract } from '@/lib/api/contracts/tools/aws/iam-simulate-principal-policy'
import { awsIamUpdateAccessKeyContract } from '@/lib/api/contracts/tools/aws/iam-update-access-key'
import {
  executeIamAddUserToGroup,
  executeIamAttachRolePolicy,
  executeIamAttachUserPolicy,
  executeIamCreateAccessKey,
  executeIamCreateRole,
  executeIamCreateUser,
  executeIamDeactivateMfaDevice,
  executeIamDeleteAccessKey,
  executeIamDeleteLoginProfile,
  executeIamDeleteRole,
  executeIamDeleteServiceSpecificCredential,
  executeIamDeleteSigningCertificate,
  executeIamDeleteSshPublicKey,
  executeIamDeleteUser,
  executeIamDeleteUserPermissionsBoundary,
  executeIamDeleteUserPolicy,
  executeIamDeleteVirtualMfaDevice,
  executeIamDetachRolePolicy,
  executeIamDetachUserPolicy,
  executeIamGetAccessKeyLastUsed,
  executeIamGetPolicy,
  executeIamGetRole,
  executeIamGetUser,
  executeIamListAccessKeys,
  executeIamListAttachedRolePolicies,
  executeIamListAttachedUserPolicies,
  executeIamListGroups,
  executeIamListGroupsForUser,
  executeIamListMfaDevices,
  executeIamListPolicies,
  executeIamListRoles,
  executeIamListServiceSpecificCredentials,
  executeIamListSigningCertificates,
  executeIamListSshPublicKeys,
  executeIamListUserPolicies,
  executeIamListUsers,
  executeIamListVirtualMfaDevices,
  executeIamRemoveUserFromGroup,
  executeIamSimulatePrincipalPolicy,
  executeIamUpdateAccessKey,
} from '@/lib/internal/iam/operations'
import { executeInternalJsonToolOperation } from '@/lib/internal/tool-operations/execute-json-operation'
import type { InternalToolOperationHandler } from '@/lib/internal/tool-operations/types'

export const executeIamTool: InternalToolOperationHandler = async ({ toolId, input, signal }) => {
  signal?.throwIfAborted()

  switch (toolId) {
    case 'iam_add_user_to_group':
      return executeInternalJsonToolOperation(
        awsIamAddUserToGroupContract,
        input,
        executeIamAddUserToGroup,
        'Failed to add user to group',
        signal
      )
    case 'iam_attach_role_policy':
      return executeInternalJsonToolOperation(
        awsIamAttachRolePolicyContract,
        input,
        executeIamAttachRolePolicy,
        'Failed to attach role policy',
        signal
      )
    case 'iam_attach_user_policy':
      return executeInternalJsonToolOperation(
        awsIamAttachUserPolicyContract,
        input,
        executeIamAttachUserPolicy,
        'Failed to attach user policy',
        signal
      )
    case 'iam_create_access_key':
      return executeInternalJsonToolOperation(
        awsIamCreateAccessKeyContract,
        input,
        executeIamCreateAccessKey,
        'Failed to create access key',
        signal
      )
    case 'iam_create_role':
      return executeInternalJsonToolOperation(
        awsIamCreateRoleContract,
        input,
        executeIamCreateRole,
        'Failed to create IAM role',
        signal
      )
    case 'iam_create_user':
      return executeInternalJsonToolOperation(
        awsIamCreateUserContract,
        input,
        executeIamCreateUser,
        'Failed to create IAM user',
        signal
      )
    case 'iam_delete_access_key':
      return executeInternalJsonToolOperation(
        awsIamDeleteAccessKeyContract,
        input,
        executeIamDeleteAccessKey,
        'Failed to delete access key',
        signal
      )
    case 'iam_delete_role':
      return executeInternalJsonToolOperation(
        awsIamDeleteRoleContract,
        input,
        executeIamDeleteRole,
        'Failed to delete IAM role',
        signal
      )
    case 'iam_delete_user':
      return executeInternalJsonToolOperation(
        awsIamDeleteUserContract,
        input,
        executeIamDeleteUser,
        'Failed to delete IAM user',
        signal
      )
    case 'iam_detach_role_policy':
      return executeInternalJsonToolOperation(
        awsIamDetachRolePolicyContract,
        input,
        executeIamDetachRolePolicy,
        'Failed to detach role policy',
        signal
      )
    case 'iam_detach_user_policy':
      return executeInternalJsonToolOperation(
        awsIamDetachUserPolicyContract,
        input,
        executeIamDetachUserPolicy,
        'Failed to detach user policy',
        signal
      )
    case 'iam_get_policy':
      return executeInternalJsonToolOperation(
        awsIamGetPolicyContract,
        input,
        executeIamGetPolicy,
        'Failed to get IAM policy',
        signal
      )
    case 'iam_get_role':
      return executeInternalJsonToolOperation(
        awsIamGetRoleContract,
        input,
        executeIamGetRole,
        'Failed to get IAM role',
        signal
      )
    case 'iam_get_user':
      return executeInternalJsonToolOperation(
        awsIamGetUserContract,
        input,
        executeIamGetUser,
        'Failed to get IAM user',
        signal
      )
    case 'iam_list_access_keys':
      return executeInternalJsonToolOperation(
        awsIamListAccessKeysContract,
        input,
        executeIamListAccessKeys,
        'Failed to list access keys',
        signal
      )
    case 'iam_list_attached_role_policies':
      return executeInternalJsonToolOperation(
        awsIamListAttachedRolePoliciesContract,
        input,
        executeIamListAttachedRolePolicies,
        'Failed to list attached role policies',
        signal
      )
    case 'iam_list_attached_user_policies':
      return executeInternalJsonToolOperation(
        awsIamListAttachedUserPoliciesContract,
        input,
        executeIamListAttachedUserPolicies,
        'Failed to list attached user policies',
        signal
      )
    case 'iam_list_groups':
      return executeInternalJsonToolOperation(
        awsIamListGroupsContract,
        input,
        executeIamListGroups,
        'Failed to list IAM groups',
        signal
      )
    case 'iam_list_policies':
      return executeInternalJsonToolOperation(
        awsIamListPoliciesContract,
        input,
        executeIamListPolicies,
        'Failed to list IAM policies',
        signal
      )
    case 'iam_list_roles':
      return executeInternalJsonToolOperation(
        awsIamListRolesContract,
        input,
        executeIamListRoles,
        'Failed to list IAM roles',
        signal
      )
    case 'iam_list_users':
      return executeInternalJsonToolOperation(
        awsIamListUsersContract,
        input,
        executeIamListUsers,
        'Failed to list IAM users',
        signal
      )
    case 'iam_remove_user_from_group':
      return executeInternalJsonToolOperation(
        awsIamRemoveUserFromGroupContract,
        input,
        executeIamRemoveUserFromGroup,
        'Failed to remove user from group',
        signal
      )
    case 'iam_simulate_principal_policy':
      return executeInternalJsonToolOperation(
        awsIamSimulatePrincipalPolicyContract,
        input,
        executeIamSimulatePrincipalPolicy,
        'Failed to simulate principal policy',
        signal
      )
    case 'iam_update_access_key':
      return executeInternalJsonToolOperation(
        awsIamUpdateAccessKeyContract,
        input,
        executeIamUpdateAccessKey,
        'Failed to update access key',
        signal
      )
    case 'iam_deactivate_mfa_device':
      return executeInternalJsonToolOperation(
        awsIamDeactivateMfaDeviceContract,
        input,
        executeIamDeactivateMfaDevice,
        'Failed to deactivate MFA device',
        signal
      )
    case 'iam_delete_login_profile':
      return executeInternalJsonToolOperation(
        awsIamDeleteLoginProfileContract,
        input,
        executeIamDeleteLoginProfile,
        'Failed to delete login profile',
        signal
      )
    case 'iam_delete_service_specific_credential':
      return executeInternalJsonToolOperation(
        awsIamDeleteServiceSpecificCredentialContract,
        input,
        executeIamDeleteServiceSpecificCredential,
        'Failed to delete service-specific credential',
        signal
      )
    case 'iam_delete_signing_certificate':
      return executeInternalJsonToolOperation(
        awsIamDeleteSigningCertificateContract,
        input,
        executeIamDeleteSigningCertificate,
        'Failed to delete signing certificate',
        signal
      )
    case 'iam_delete_ssh_public_key':
      return executeInternalJsonToolOperation(
        awsIamDeleteSshPublicKeyContract,
        input,
        executeIamDeleteSshPublicKey,
        'Failed to delete SSH public key',
        signal
      )
    case 'iam_delete_user_policy':
      return executeInternalJsonToolOperation(
        awsIamDeleteUserPolicyContract,
        input,
        executeIamDeleteUserPolicy,
        'Failed to delete inline user policy',
        signal
      )
    case 'iam_delete_virtual_mfa_device':
      return executeInternalJsonToolOperation(
        awsIamDeleteVirtualMfaDeviceContract,
        input,
        executeIamDeleteVirtualMfaDevice,
        'Failed to delete virtual MFA device',
        signal
      )
    case 'iam_get_access_key_last_used':
      return executeInternalJsonToolOperation(
        awsIamGetAccessKeyLastUsedContract,
        input,
        executeIamGetAccessKeyLastUsed,
        'Failed to get access key last used',
        signal
      )
    case 'iam_list_groups_for_user':
      return executeInternalJsonToolOperation(
        awsIamListGroupsForUserContract,
        input,
        executeIamListGroupsForUser,
        'Failed to list groups for user',
        signal
      )
    case 'iam_list_mfa_devices':
      return executeInternalJsonToolOperation(
        awsIamListMfaDevicesContract,
        input,
        executeIamListMfaDevices,
        'Failed to list MFA devices',
        signal
      )
    case 'iam_list_service_specific_credentials':
      return executeInternalJsonToolOperation(
        awsIamListServiceSpecificCredentialsContract,
        input,
        executeIamListServiceSpecificCredentials,
        'Failed to list service-specific credentials',
        signal
      )
    case 'iam_list_signing_certificates':
      return executeInternalJsonToolOperation(
        awsIamListSigningCertificatesContract,
        input,
        executeIamListSigningCertificates,
        'Failed to list signing certificates',
        signal
      )
    case 'iam_list_ssh_public_keys':
      return executeInternalJsonToolOperation(
        awsIamListSshPublicKeysContract,
        input,
        executeIamListSshPublicKeys,
        'Failed to list SSH public keys',
        signal
      )
    case 'iam_list_user_policies':
      return executeInternalJsonToolOperation(
        awsIamListUserPoliciesContract,
        input,
        executeIamListUserPolicies,
        'Failed to list inline user policies',
        signal
      )
    case 'iam_delete_user_permissions_boundary':
      return executeInternalJsonToolOperation(
        awsIamDeleteUserPermissionsBoundaryContract,
        input,
        executeIamDeleteUserPermissionsBoundary,
        'Failed to delete user permissions boundary',
        signal
      )
    case 'iam_list_virtual_mfa_devices':
      return executeInternalJsonToolOperation(
        awsIamListVirtualMfaDevicesContract,
        input,
        executeIamListVirtualMfaDevices,
        'Failed to list virtual MFA devices',
        signal
      )
    default:
      return Response.json({ error: `Unsupported IAM tool: ${toolId}` }, { status: 500 })
  }
}
