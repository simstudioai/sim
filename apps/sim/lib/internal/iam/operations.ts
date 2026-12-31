import type { IAMClient } from '@aws-sdk/client-iam'
import type { AwsIamAddUserToGroupBody } from '@/lib/api/contracts/tools/aws/iam-add-user-to-group'
import type { AwsIamAttachRolePolicyBody } from '@/lib/api/contracts/tools/aws/iam-attach-role-policy'
import type { AwsIamAttachUserPolicyBody } from '@/lib/api/contracts/tools/aws/iam-attach-user-policy'
import type { AwsIamCreateAccessKeyBody } from '@/lib/api/contracts/tools/aws/iam-create-access-key'
import type { AwsIamCreateRoleBody } from '@/lib/api/contracts/tools/aws/iam-create-role'
import type { AwsIamCreateUserBody } from '@/lib/api/contracts/tools/aws/iam-create-user'
import type { AwsIamDeactivateMfaDeviceBody } from '@/lib/api/contracts/tools/aws/iam-deactivate-mfa-device'
import type { AwsIamDeleteAccessKeyBody } from '@/lib/api/contracts/tools/aws/iam-delete-access-key'
import type { AwsIamDeleteLoginProfileBody } from '@/lib/api/contracts/tools/aws/iam-delete-login-profile'
import type { AwsIamDeleteRoleBody } from '@/lib/api/contracts/tools/aws/iam-delete-role'
import type { AwsIamDeleteServiceSpecificCredentialBody } from '@/lib/api/contracts/tools/aws/iam-delete-service-specific-credential'
import type { AwsIamDeleteSigningCertificateBody } from '@/lib/api/contracts/tools/aws/iam-delete-signing-certificate'
import type { AwsIamDeleteSshPublicKeyBody } from '@/lib/api/contracts/tools/aws/iam-delete-ssh-public-key'
import type { AwsIamDeleteUserBody } from '@/lib/api/contracts/tools/aws/iam-delete-user'
import type { AwsIamDeleteUserPermissionsBoundaryBody } from '@/lib/api/contracts/tools/aws/iam-delete-user-permissions-boundary'
import type { AwsIamDeleteUserPolicyBody } from '@/lib/api/contracts/tools/aws/iam-delete-user-policy'
import type { AwsIamDeleteVirtualMfaDeviceBody } from '@/lib/api/contracts/tools/aws/iam-delete-virtual-mfa-device'
import type { AwsIamDetachRolePolicyBody } from '@/lib/api/contracts/tools/aws/iam-detach-role-policy'
import type { AwsIamDetachUserPolicyBody } from '@/lib/api/contracts/tools/aws/iam-detach-user-policy'
import type { AwsIamGetAccessKeyLastUsedBody } from '@/lib/api/contracts/tools/aws/iam-get-access-key-last-used'
import type { AwsIamGetPolicyBody } from '@/lib/api/contracts/tools/aws/iam-get-policy'
import type { AwsIamGetRoleBody } from '@/lib/api/contracts/tools/aws/iam-get-role'
import type { AwsIamGetUserBody } from '@/lib/api/contracts/tools/aws/iam-get-user'
import type { AwsIamListAccessKeysBody } from '@/lib/api/contracts/tools/aws/iam-list-access-keys'
import type { AwsIamListAttachedRolePoliciesBody } from '@/lib/api/contracts/tools/aws/iam-list-attached-role-policies'
import type { AwsIamListAttachedUserPoliciesBody } from '@/lib/api/contracts/tools/aws/iam-list-attached-user-policies'
import type { AwsIamListGroupsBody } from '@/lib/api/contracts/tools/aws/iam-list-groups'
import type { AwsIamListGroupsForUserBody } from '@/lib/api/contracts/tools/aws/iam-list-groups-for-user'
import type { AwsIamListMfaDevicesBody } from '@/lib/api/contracts/tools/aws/iam-list-mfa-devices'
import type { AwsIamListPoliciesBody } from '@/lib/api/contracts/tools/aws/iam-list-policies'
import type { AwsIamListRolesBody } from '@/lib/api/contracts/tools/aws/iam-list-roles'
import type { AwsIamListServiceSpecificCredentialsBody } from '@/lib/api/contracts/tools/aws/iam-list-service-specific-credentials'
import type { AwsIamListSigningCertificatesBody } from '@/lib/api/contracts/tools/aws/iam-list-signing-certificates'
import type { AwsIamListSshPublicKeysBody } from '@/lib/api/contracts/tools/aws/iam-list-ssh-public-keys'
import type { AwsIamListUserPoliciesBody } from '@/lib/api/contracts/tools/aws/iam-list-user-policies'
import type { AwsIamListUsersBody } from '@/lib/api/contracts/tools/aws/iam-list-users'
import type { AwsIamListVirtualMfaDevicesBody } from '@/lib/api/contracts/tools/aws/iam-list-virtual-mfa-devices'
import type { AwsIamRemoveUserFromGroupBody } from '@/lib/api/contracts/tools/aws/iam-remove-user-from-group'
import type { AwsIamSimulatePrincipalPolicyBody } from '@/lib/api/contracts/tools/aws/iam-simulate-principal-policy'
import type { AwsIamUpdateAccessKeyBody } from '@/lib/api/contracts/tools/aws/iam-update-access-key'
import {
  addUserToGroup,
  attachRolePolicy,
  attachUserPolicy,
  createAccessKey,
  createIAMClient,
  createRole,
  createUser,
  deactivateMfaDevice,
  deleteAccessKey,
  deleteLoginProfile,
  deleteRole,
  deleteServiceSpecificCredential,
  deleteSigningCertificate,
  deleteSshPublicKey,
  deleteUser,
  deleteUserPermissionsBoundary,
  deleteUserPolicy,
  deleteVirtualMfaDevice,
  detachRolePolicy,
  detachUserPolicy,
  getAccessKeyLastUsed,
  getPolicy,
  getRole,
  getUser,
  listAccessKeys,
  listAttachedRolePolicies,
  listAttachedUserPolicies,
  listGroups,
  listGroupsForUser,
  listMfaDevices,
  listPolicies,
  listRoles,
  listServiceSpecificCredentials,
  listSigningCertificates,
  listSshPublicKeys,
  listUserPolicies,
  listUsers,
  listVirtualMfaDevices,
  removeUserFromGroup,
  simulatePrincipalPolicy,
  updateAccessKey,
} from '@/lib/internal/iam/client'
import type { IAMConnectionConfig } from '@/tools/iam/types'

async function withIamClient<T>(
  config: IAMConnectionConfig,
  operation: (client: IAMClient) => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  signal?.throwIfAborted()
  const client = createIAMClient(config)
  try {
    const result = await operation(client)
    signal?.throwIfAborted()
    return result
  } finally {
    client.destroy()
  }
}

export async function executeIamListUsers(input: AwsIamListUsersBody, signal?: AbortSignal) {
  return withIamClient(
    input,
    (client) => listUsers(client, input.pathPrefix, input.maxItems, input.marker, signal),
    signal
  )
}

export async function executeIamGetUser(input: AwsIamGetUserBody, signal?: AbortSignal) {
  return withIamClient(input, (client) => getUser(client, input.userName, signal), signal)
}

export async function executeIamCreateUser(input: AwsIamCreateUserBody, signal?: AbortSignal) {
  return withIamClient(
    input,
    async (client) => {
      const result = await createUser(
        client,
        input.userName,
        input.path,
        input.permissionsBoundary,
        input.tags,
        signal
      )
      return { message: `User "${result.userName}" created successfully`, ...result }
    },
    signal
  )
}

export async function executeIamDeleteUser(input: AwsIamDeleteUserBody, signal?: AbortSignal) {
  return withIamClient(
    input,
    async (client) => {
      await deleteUser(client, input.userName, signal)
      return { message: `User "${input.userName}" deleted successfully` }
    },
    signal
  )
}

export async function executeIamListRoles(input: AwsIamListRolesBody, signal?: AbortSignal) {
  return withIamClient(
    input,
    (client) => listRoles(client, input.pathPrefix, input.maxItems, input.marker, signal),
    signal
  )
}

export async function executeIamGetRole(input: AwsIamGetRoleBody, signal?: AbortSignal) {
  return withIamClient(input, (client) => getRole(client, input.roleName, signal), signal)
}

export async function executeIamCreateRole(input: AwsIamCreateRoleBody, signal?: AbortSignal) {
  return withIamClient(
    input,
    async (client) => {
      const result = await createRole(
        client,
        input.roleName,
        input.assumeRolePolicyDocument,
        input.description,
        input.path,
        input.maxSessionDuration,
        input.permissionsBoundary,
        input.tags,
        signal
      )
      return { message: `Role "${result.roleName}" created successfully`, ...result }
    },
    signal
  )
}

export async function executeIamDeleteRole(input: AwsIamDeleteRoleBody, signal?: AbortSignal) {
  return withIamClient(
    input,
    async (client) => {
      await deleteRole(client, input.roleName, signal)
      return { message: `Role "${input.roleName}" deleted successfully` }
    },
    signal
  )
}

export async function executeIamAttachUserPolicy(
  input: AwsIamAttachUserPolicyBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      await attachUserPolicy(client, input.userName, input.policyArn, signal)
      return { message: `Policy "${input.policyArn}" attached to user "${input.userName}"` }
    },
    signal
  )
}

export async function executeIamDetachUserPolicy(
  input: AwsIamDetachUserPolicyBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      await detachUserPolicy(client, input.userName, input.policyArn, signal)
      return { message: `Policy "${input.policyArn}" detached from user "${input.userName}"` }
    },
    signal
  )
}

export async function executeIamAttachRolePolicy(
  input: AwsIamAttachRolePolicyBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      await attachRolePolicy(client, input.roleName, input.policyArn, signal)
      return { message: `Policy "${input.policyArn}" attached to role "${input.roleName}"` }
    },
    signal
  )
}

export async function executeIamDetachRolePolicy(
  input: AwsIamDetachRolePolicyBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      await detachRolePolicy(client, input.roleName, input.policyArn, signal)
      return { message: `Policy "${input.policyArn}" detached from role "${input.roleName}"` }
    },
    signal
  )
}

export async function executeIamListPolicies(input: AwsIamListPoliciesBody, signal?: AbortSignal) {
  return withIamClient(
    input,
    (client) =>
      listPolicies(
        client,
        input.scope,
        input.onlyAttached,
        input.pathPrefix,
        input.maxItems,
        input.marker,
        input.policyUsageFilter,
        signal
      ),
    signal
  )
}

export async function executeIamCreateAccessKey(
  input: AwsIamCreateAccessKeyBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      const result = await createAccessKey(client, input.userName, signal)
      return { message: `Access key created for user "${result.userName}"`, ...result }
    },
    signal
  )
}

export async function executeIamDeleteAccessKey(
  input: AwsIamDeleteAccessKeyBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      await deleteAccessKey(client, input.accessKeyIdToDelete, input.userName, signal)
      return { message: `Access key "${input.accessKeyIdToDelete}" deleted` }
    },
    signal
  )
}

export async function executeIamListGroups(input: AwsIamListGroupsBody, signal?: AbortSignal) {
  return withIamClient(
    input,
    (client) => listGroups(client, input.pathPrefix, input.maxItems, input.marker, signal),
    signal
  )
}

export async function executeIamAddUserToGroup(
  input: AwsIamAddUserToGroupBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      await addUserToGroup(client, input.userName, input.groupName, signal)
      return { message: `User "${input.userName}" added to group "${input.groupName}"` }
    },
    signal
  )
}

export async function executeIamRemoveUserFromGroup(
  input: AwsIamRemoveUserFromGroupBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      await removeUserFromGroup(client, input.userName, input.groupName, signal)
      return { message: `User "${input.userName}" removed from group "${input.groupName}"` }
    },
    signal
  )
}

export async function executeIamListAttachedRolePolicies(
  input: AwsIamListAttachedRolePoliciesBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    (client) =>
      listAttachedRolePolicies(
        client,
        input.roleName,
        input.pathPrefix,
        input.maxItems,
        input.marker,
        signal
      ),
    signal
  )
}

export async function executeIamListAttachedUserPolicies(
  input: AwsIamListAttachedUserPoliciesBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    (client) =>
      listAttachedUserPolicies(
        client,
        input.userName,
        input.pathPrefix,
        input.maxItems,
        input.marker,
        signal
      ),
    signal
  )
}

export async function executeIamSimulatePrincipalPolicy(
  input: AwsIamSimulatePrincipalPolicyBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    (client) =>
      simulatePrincipalPolicy(
        client,
        {
          policySourceArn: input.policySourceArn,
          actionNames: input.actionNames,
          resourceArns: input.resourceArns,
          contextEntries: input.contextEntries,
          maxResults: input.maxResults,
          marker: input.marker,
        },
        signal
      ),
    signal
  )
}

export async function executeIamGetPolicy(input: AwsIamGetPolicyBody, signal?: AbortSignal) {
  return withIamClient(input, (client) => getPolicy(client, input.policyArn, signal), signal)
}

export async function executeIamListAccessKeys(
  input: AwsIamListAccessKeysBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    (client) => listAccessKeys(client, input.userName, input.maxItems, input.marker, signal),
    signal
  )
}

export async function executeIamUpdateAccessKey(
  input: AwsIamUpdateAccessKeyBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      await updateAccessKey(client, input.accessKeyIdToUpdate, input.status, input.userName, signal)
      return {
        message: `Access key "${input.accessKeyIdToUpdate}" set to ${input.status}`,
      }
    },
    signal
  )
}

export async function executeIamListGroupsForUser(
  input: AwsIamListGroupsForUserBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    (client) => listGroupsForUser(client, input.userName, input, signal),
    signal
  )
}

export async function executeIamDeleteLoginProfile(
  input: AwsIamDeleteLoginProfileBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      await deleteLoginProfile(client, input.userName, signal)
      return { message: `Console password removed from user "${input.userName}"` }
    },
    signal
  )
}

export async function executeIamListMfaDevices(
  input: AwsIamListMfaDevicesBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    (client) => listMfaDevices(client, input.userName, input, signal),
    signal
  )
}

export async function executeIamDeactivateMfaDevice(
  input: AwsIamDeactivateMfaDeviceBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      await deactivateMfaDevice(client, input.userName, input.serialNumber, signal)
      return {
        message: `MFA device "${input.serialNumber}" deactivated for user "${input.userName}"`,
      }
    },
    signal
  )
}

export async function executeIamDeleteVirtualMfaDevice(
  input: AwsIamDeleteVirtualMfaDeviceBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      await deleteVirtualMfaDevice(client, input.serialNumber, signal)
      return { message: `Virtual MFA device "${input.serialNumber}" deleted` }
    },
    signal
  )
}

export async function executeIamListUserPolicies(
  input: AwsIamListUserPoliciesBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    (client) => listUserPolicies(client, input.userName, input, signal),
    signal
  )
}

export async function executeIamDeleteUserPolicy(
  input: AwsIamDeleteUserPolicyBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      await deleteUserPolicy(client, input.userName, input.policyName, signal)
      return {
        message: `Inline policy "${input.policyName}" deleted from user "${input.userName}"`,
      }
    },
    signal
  )
}

export async function executeIamListSigningCertificates(
  input: AwsIamListSigningCertificatesBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    (client) => listSigningCertificates(client, input.userName, input, signal),
    signal
  )
}

export async function executeIamDeleteSigningCertificate(
  input: AwsIamDeleteSigningCertificateBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      await deleteSigningCertificate(client, input.userName, input.certificateId, signal)
      return {
        message: `Signing certificate "${input.certificateId}" deleted from user "${input.userName}"`,
      }
    },
    signal
  )
}

export async function executeIamListSshPublicKeys(
  input: AwsIamListSshPublicKeysBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    (client) => listSshPublicKeys(client, input.userName, input, signal),
    signal
  )
}

export async function executeIamDeleteSshPublicKey(
  input: AwsIamDeleteSshPublicKeyBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      await deleteSshPublicKey(client, input.userName, input.sshPublicKeyId, signal)
      return {
        message: `SSH public key "${input.sshPublicKeyId}" deleted from user "${input.userName}"`,
      }
    },
    signal
  )
}

export async function executeIamListServiceSpecificCredentials(
  input: AwsIamListServiceSpecificCredentialsBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    (client) =>
      listServiceSpecificCredentials(
        client,
        { userName: input.userName, allUsers: input.allUsers, serviceName: input.serviceName },
        input,
        signal
      ),
    signal
  )
}

export async function executeIamDeleteServiceSpecificCredential(
  input: AwsIamDeleteServiceSpecificCredentialBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      await deleteServiceSpecificCredential(
        client,
        input.userName,
        input.serviceSpecificCredentialId,
        signal
      )
      return {
        message: `Service-specific credential "${input.serviceSpecificCredentialId}" deleted from user "${input.userName}"`,
      }
    },
    signal
  )
}

export async function executeIamGetAccessKeyLastUsed(
  input: AwsIamGetAccessKeyLastUsedBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    (client) => getAccessKeyLastUsed(client, input.accessKeyIdToCheck, signal),
    signal
  )
}

export async function executeIamListVirtualMfaDevices(
  input: AwsIamListVirtualMfaDevicesBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    (client) => listVirtualMfaDevices(client, input.assignmentStatus, input, signal),
    signal
  )
}

export async function executeIamDeleteUserPermissionsBoundary(
  input: AwsIamDeleteUserPermissionsBoundaryBody,
  signal?: AbortSignal
) {
  return withIamClient(
    input,
    async (client) => {
      await deleteUserPermissionsBoundary(client, input.userName, signal)
      return { message: `Permissions boundary removed from user "${input.userName}"` }
    },
    signal
  )
}
