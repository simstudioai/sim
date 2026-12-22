import type { ToolResponse } from '@/tools/types'

export interface IAMConnectionConfig {
  region: string
  accessKeyId: string
  secretAccessKey: string
}

export interface IAMListUsersParams extends IAMConnectionConfig {
  pathPrefix?: string | null
  maxItems?: number | null
  marker?: string | null
}

export interface IAMGetUserParams extends IAMConnectionConfig {
  userName?: string | null
}

export interface IAMCreateUserParams extends IAMConnectionConfig {
  userName: string
  path?: string | null
  permissionsBoundary?: string | null
  tags?: string | null
}

export interface IAMDeleteUserParams extends IAMConnectionConfig {
  userName: string
}

export interface IAMListRolesParams extends IAMConnectionConfig {
  pathPrefix?: string | null
  maxItems?: number | null
  marker?: string | null
}

export interface IAMGetRoleParams extends IAMConnectionConfig {
  roleName: string
}

export interface IAMCreateRoleParams extends IAMConnectionConfig {
  roleName: string
  assumeRolePolicyDocument: string
  description?: string | null
  path?: string | null
  maxSessionDuration?: number | null
  permissionsBoundary?: string | null
  tags?: string | null
}

export interface IAMDeleteRoleParams extends IAMConnectionConfig {
  roleName: string
}

export interface IAMAttachUserPolicyParams extends IAMConnectionConfig {
  userName: string
  policyArn: string
}

export interface IAMDetachUserPolicyParams extends IAMConnectionConfig {
  userName: string
  policyArn: string
}

export interface IAMAttachRolePolicyParams extends IAMConnectionConfig {
  roleName: string
  policyArn: string
}

export interface IAMDetachRolePolicyParams extends IAMConnectionConfig {
  roleName: string
  policyArn: string
}

type IAMPolicyScope = 'All' | 'AWS' | 'Local'

type IAMPolicyUsageFilter = 'PermissionsPolicy' | 'PermissionsBoundary'

export interface IAMListPoliciesParams extends IAMConnectionConfig {
  scope?: IAMPolicyScope | null
  onlyAttached?: boolean | null
  pathPrefix?: string | null
  maxItems?: number | null
  marker?: string | null
  policyUsageFilter?: IAMPolicyUsageFilter | null
}

export interface IAMGetPolicyParams extends IAMConnectionConfig {
  policyArn: string
}

export interface IAMCreateAccessKeyParams extends IAMConnectionConfig {
  userName?: string | null
}

export interface IAMDeleteAccessKeyParams extends IAMConnectionConfig {
  accessKeyIdToDelete: string
  userName?: string | null
}

export interface IAMListAccessKeysParams extends IAMConnectionConfig {
  userName?: string | null
  maxItems?: number | null
  marker?: string | null
}

/** AWS accepts `Expired` on the wire, but only `Active`/`Inactive` are settable. */
type IAMAccessKeyStatus = 'Active' | 'Inactive'

export interface IAMUpdateAccessKeyParams extends IAMConnectionConfig {
  accessKeyIdToUpdate: string
  status: IAMAccessKeyStatus
  userName?: string | null
}

export interface IAMListGroupsParams extends IAMConnectionConfig {
  pathPrefix?: string | null
  maxItems?: number | null
  marker?: string | null
}

export interface IAMAddUserToGroupParams extends IAMConnectionConfig {
  userName: string
  groupName: string
}

export interface IAMRemoveUserFromGroupParams extends IAMConnectionConfig {
  userName: string
  groupName: string
}

export interface IAMListUsersResponse extends ToolResponse {
  output: {
    users: Array<{
      userName: string
      userId: string
      arn: string
      path: string
      createDate: string | null
      passwordLastUsed: string | null
    }>
    isTruncated: boolean
    marker: string | null
    count: number
  }
  error?: string
}

export interface IAMGetUserResponse extends ToolResponse {
  output: {
    userName: string
    userId: string
    arn: string
    path: string
    createDate: string | null
    passwordLastUsed: string | null
    permissionsBoundaryArn: string | null
    tags: Array<{ key: string; value: string }>
  }
  error?: string
}

export interface IAMCreateUserResponse extends ToolResponse {
  output: {
    message: string
    userName: string
    userId: string
    arn: string
    path: string
    createDate: string | null
    permissionsBoundaryArn: string | null
    tags: Array<{ key: string; value: string }>
  }
  error?: string
}

export interface IAMDeleteUserResponse extends ToolResponse {
  output: { message: string }
  error?: string
}

export interface IAMListRolesResponse extends ToolResponse {
  output: {
    roles: Array<{
      roleName: string
      roleId: string
      arn: string
      path: string
      createDate: string | null
      description: string | null
      maxSessionDuration: number | null
    }>
    isTruncated: boolean
    marker: string | null
    count: number
  }
  error?: string
}

export interface IAMGetRoleResponse extends ToolResponse {
  output: {
    roleName: string
    roleId: string
    arn: string
    path: string
    createDate: string | null
    description: string | null
    maxSessionDuration: number | null
    assumeRolePolicyDocument: string | null
    roleLastUsedDate: string | null
    roleLastUsedRegion: string | null
    permissionsBoundaryArn: string | null
    tags: Array<{ key: string; value: string }>
  }
  error?: string
}

export interface IAMCreateRoleResponse extends ToolResponse {
  output: {
    message: string
    roleName: string
    roleId: string
    arn: string
    path: string
    createDate: string | null
    permissionsBoundaryArn: string | null
    tags: Array<{ key: string; value: string }>
  }
  error?: string
}

export interface IAMDeleteRoleResponse extends ToolResponse {
  output: { message: string }
  error?: string
}

export interface IAMAttachPolicyResponse extends ToolResponse {
  output: { message: string }
  error?: string
}

export interface IAMDetachPolicyResponse extends ToolResponse {
  output: { message: string }
  error?: string
}

export interface IAMListPoliciesResponse extends ToolResponse {
  output: {
    policies: Array<{
      policyName: string
      policyId: string
      arn: string
      path: string
      attachmentCount: number
      isAttachable: boolean
      createDate: string | null
      updateDate: string | null
      defaultVersionId: string | null
      permissionsBoundaryUsageCount: number
    }>
    isTruncated: boolean
    marker: string | null
    count: number
  }
  error?: string
}

export interface IAMCreateAccessKeyResponse extends ToolResponse {
  output: {
    message: string
    accessKeyId: string
    secretAccessKey: string
    userName: string
    status: string
    createDate: string | null
  }
  error?: string
}

export interface IAMDeleteAccessKeyResponse extends ToolResponse {
  output: { message: string }
  error?: string
}

export interface IAMListGroupsResponse extends ToolResponse {
  output: {
    groups: Array<{
      groupName: string
      groupId: string
      arn: string
      path: string
      createDate: string | null
    }>
    isTruncated: boolean
    marker: string | null
    count: number
  }
  error?: string
}

export interface IAMGroupMembershipResponse extends ToolResponse {
  output: { message: string }
  error?: string
}

export interface IAMListAttachedRolePoliciesParams extends IAMConnectionConfig {
  roleName: string
  pathPrefix?: string | null
  maxItems?: number | null
  marker?: string | null
}

export interface IAMListAttachedUserPoliciesParams extends IAMConnectionConfig {
  userName: string
  pathPrefix?: string | null
  maxItems?: number | null
  marker?: string | null
}

type IAMContextKeyType =
  | 'binary'
  | 'binaryList'
  | 'boolean'
  | 'booleanList'
  | 'date'
  | 'dateList'
  | 'ip'
  | 'ipList'
  | 'numeric'
  | 'numericList'
  | 'string'
  | 'stringList'

/** One condition context key supplied to a simulation, e.g. `aws:SourceIp`. */
export interface IAMSimulateContextEntry {
  contextKeyName: string
  contextKeyValues: string[]
  contextKeyType: IAMContextKeyType
}

export interface IAMSimulatePrincipalPolicyParams extends IAMConnectionConfig {
  policySourceArn: string
  actionNames: string
  resourceArns?: string | null
  contextEntries?: IAMSimulateContextEntry[] | null
  maxResults?: number | null
  marker?: string | null
}

export interface IAMListAttachedPoliciesResponse extends ToolResponse {
  output: {
    attachedPolicies: Array<{
      policyName: string
      policyArn: string
    }>
    isTruncated: boolean
    marker: string | null
    count: number
  }
  error?: string
}

interface IAMSimulateMatchedStatement {
  sourcePolicyId: string
  sourcePolicyType: string
}

/**
 * The decision for one concrete resource ARN. AWS returns a single evaluation result per
 * action regardless of how many resource ARNs were simulated, so this is the only place
 * a per-ARN decision is reported.
 */
interface IAMSimulateResourceSpecificResult {
  evalResourceName: string
  evalResourceDecision: string
  matchedStatements: IAMSimulateMatchedStatement[]
  missingContextValues: string[]
  permissionsBoundaryAllowed: boolean | null
}

interface IAMSimulateEvaluationResult {
  evalActionName: string
  /** The resource-type ARN template AWS echoes back, not a customer resource ARN. */
  evalResourceName: string
  /** The aggregate, most-restrictive decision across every simulated resource. */
  evalDecision: string
  matchedStatements: IAMSimulateMatchedStatement[]
  missingContextValues: string[]
  permissionsBoundaryAllowed: boolean | null
  resourceSpecificResults: IAMSimulateResourceSpecificResult[]
}

export interface IAMSimulatePrincipalPolicyResponse extends ToolResponse {
  output: {
    evaluationResults: IAMSimulateEvaluationResult[]
    isTruncated: boolean
    marker: string | null
    count: number
  }
  error?: string
}

export interface IAMGetPolicyResponse extends ToolResponse {
  output: {
    policyName: string
    policyId: string
    arn: string
    path: string
    attachmentCount: number
    isAttachable: boolean
    createDate: string | null
    updateDate: string | null
    description: string | null
    defaultVersionId: string | null
    permissionsBoundaryUsageCount: number
    tags: Array<{ key: string; value: string }>
  }
  error?: string
}

export interface IAMListAccessKeysResponse extends ToolResponse {
  output: {
    accessKeys: Array<{
      accessKeyId: string
      userName: string
      status: string
      createDate: string | null
    }>
    isTruncated: boolean
    marker: string | null
    count: number
  }
  error?: string
}

export interface IAMUpdateAccessKeyResponse extends ToolResponse {
  output: { message: string }
  error?: string
}

export interface IAMListGroupsForUserParams extends IAMConnectionConfig {
  userName: string
  maxItems?: number | null
  marker?: string | null
}

export interface IAMListGroupsForUserResponse extends ToolResponse {
  output: {
    groups: Array<{
      groupName: string
      groupId: string
      arn: string
      path: string
      createDate: string | null
    }>
    isTruncated: boolean
    marker: string | null
    count: number
  }
  error?: string
}

export interface IAMDeleteLoginProfileParams extends IAMConnectionConfig {
  userName: string
}

export interface IAMDeleteUserPermissionsBoundaryParams extends IAMConnectionConfig {
  userName: string
}

export interface IAMListVirtualMfaDevicesParams extends IAMConnectionConfig {
  assignmentStatus?: 'Assigned' | 'Unassigned' | 'Any' | null
  maxItems?: number | null
  marker?: string | null
}

export interface IAMListVirtualMfaDevicesResponse extends ToolResponse {
  output: {
    virtualMfaDevices: Array<{
      serialNumber: string
      enableDate: string | null
      userName: string | null
      userArn: string | null
    }>
    isTruncated: boolean
    marker: string | null
    count: number
  }
  error?: string
}

export interface IAMListMfaDevicesParams extends IAMConnectionConfig {
  userName?: string | null
  maxItems?: number | null
  marker?: string | null
}

export interface IAMListMfaDevicesResponse extends ToolResponse {
  output: {
    mfaDevices: Array<{
      userName: string
      serialNumber: string
      enableDate: string | null
    }>
    isTruncated: boolean
    marker: string | null
    count: number
  }
  error?: string
}

export interface IAMDeactivateMfaDeviceParams extends IAMConnectionConfig {
  userName: string
  serialNumber: string
}

export interface IAMDeleteVirtualMfaDeviceParams extends IAMConnectionConfig {
  serialNumber: string
}

export interface IAMListUserPoliciesParams extends IAMConnectionConfig {
  userName: string
  maxItems?: number | null
  marker?: string | null
}

export interface IAMListUserPoliciesResponse extends ToolResponse {
  output: {
    policyNames: string[]
    isTruncated: boolean
    marker: string | null
    count: number
  }
  error?: string
}

export interface IAMDeleteUserPolicyParams extends IAMConnectionConfig {
  userName: string
  policyName: string
}

export interface IAMListSigningCertificatesParams extends IAMConnectionConfig {
  userName?: string | null
  maxItems?: number | null
  marker?: string | null
}

export interface IAMListSigningCertificatesResponse extends ToolResponse {
  output: {
    certificates: Array<{
      userName: string
      certificateId: string
      status: string
      uploadDate: string | null
    }>
    isTruncated: boolean
    marker: string | null
    count: number
  }
  error?: string
}

export interface IAMDeleteSigningCertificateParams extends IAMConnectionConfig {
  userName: string
  certificateId: string
}

export interface IAMListSshPublicKeysParams extends IAMConnectionConfig {
  userName?: string | null
  maxItems?: number | null
  marker?: string | null
}

export interface IAMListSshPublicKeysResponse extends ToolResponse {
  output: {
    sshPublicKeys: Array<{
      userName: string
      sshPublicKeyId: string
      status: string
      uploadDate: string | null
    }>
    isTruncated: boolean
    marker: string | null
    count: number
  }
  error?: string
}

export interface IAMDeleteSshPublicKeyParams extends IAMConnectionConfig {
  userName: string
  sshPublicKeyId: string
}

export interface IAMListServiceSpecificCredentialsParams extends IAMConnectionConfig {
  userName?: string | null
  allUsers?: boolean | null
  serviceName?: string | null
  maxItems?: number | null
  marker?: string | null
}

export interface IAMListServiceSpecificCredentialsResponse extends ToolResponse {
  output: {
    serviceSpecificCredentials: Array<{
      userName: string
      serviceName: string
      serviceUserName: string | null
      serviceCredentialAlias: string | null
      serviceSpecificCredentialId: string
      status: string
      createDate: string | null
      expirationDate: string | null
    }>
    isTruncated: boolean
    marker: string | null
    count: number
  }
  error?: string
}

export interface IAMDeleteServiceSpecificCredentialParams extends IAMConnectionConfig {
  userName: string
  serviceSpecificCredentialId: string
}

export interface IAMGetAccessKeyLastUsedParams extends IAMConnectionConfig {
  accessKeyIdToCheck: string
}

export interface IAMGetAccessKeyLastUsedResponse extends ToolResponse {
  output: {
    userName: string
    lastUsedDate: string | null
    serviceName: string
    region: string
  }
  error?: string
}

export interface IAMMessageResponse extends ToolResponse {
  output: { message: string }
  error?: string
}
