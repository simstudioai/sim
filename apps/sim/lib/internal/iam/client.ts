import type {
  AccessKeyMetadata,
  AssignmentStatusType,
  AttachedPolicy,
  ContextEntry,
  Group,
  Policy,
  PolicyScopeType,
  PolicyUsageType,
  ResourceSpecificResult,
  Role,
  Statement,
  StatusType,
  Tag,
  User,
} from '@aws-sdk/client-iam'
import {
  AddUserToGroupCommand,
  AttachRolePolicyCommand,
  AttachUserPolicyCommand,
  CreateAccessKeyCommand,
  CreateRoleCommand,
  CreateUserCommand,
  DeactivateMFADeviceCommand,
  DeleteAccessKeyCommand,
  DeleteLoginProfileCommand,
  DeleteRoleCommand,
  DeleteServiceSpecificCredentialCommand,
  DeleteSigningCertificateCommand,
  DeleteSSHPublicKeyCommand,
  DeleteUserCommand,
  DeleteUserPermissionsBoundaryCommand,
  DeleteUserPolicyCommand,
  DeleteVirtualMFADeviceCommand,
  DetachRolePolicyCommand,
  DetachUserPolicyCommand,
  GetAccessKeyLastUsedCommand,
  GetPolicyCommand,
  GetRoleCommand,
  GetUserCommand,
  IAMClient,
  ListAccessKeysCommand,
  ListAttachedRolePoliciesCommand,
  ListAttachedUserPoliciesCommand,
  ListGroupsCommand,
  ListGroupsForUserCommand,
  ListMFADevicesCommand,
  ListPoliciesCommand,
  ListRolesCommand,
  ListServiceSpecificCredentialsCommand,
  ListSigningCertificatesCommand,
  ListSSHPublicKeysCommand,
  ListUserPoliciesCommand,
  ListUsersCommand,
  ListVirtualMFADevicesCommand,
  RemoveUserFromGroupCommand,
  SimulatePrincipalPolicyCommand,
  UpdateAccessKeyCommand,
} from '@aws-sdk/client-iam'
import { awsClientConfig } from '@/lib/internal/aws/credentials'
import type { IAMConnectionConfig, IAMSimulateContextEntry } from '@/tools/iam/types'

export function createIAMClient(config: IAMConnectionConfig): IAMClient {
  return new IAMClient({
    ...awsClientConfig(config.region, config.accessKeyId, config.secretAccessKey),
  })
}

/** Parses a JSON object string of tag key/value pairs into IAM `Tag` entries. */
function parseTags(tags?: string | null): Tag[] | undefined {
  if (!tags) return undefined
  const parsed = JSON.parse(tags) as Record<string, unknown>
  const entries = Object.entries(parsed)
  return entries.length > 0
    ? entries.map(([Key, Value]) => ({ Key, Value: String(Value) }))
    : undefined
}

function mapTags(tags: Tag[] | undefined) {
  return tags?.map((t) => ({ key: t.Key ?? '', value: t.Value ?? '' })) ?? []
}

export async function listUsers(
  client: IAMClient,
  pathPrefix?: string | null,
  maxItems?: number | null,
  marker?: string | null,
  signal?: AbortSignal
) {
  const command = new ListUsersCommand({
    ...(pathPrefix ? { PathPrefix: pathPrefix } : {}),
    ...(maxItems ? { MaxItems: maxItems } : {}),
    ...(marker ? { Marker: marker } : {}),
  })

  const response = await client.send(command, { abortSignal: signal })
  const users = (response.Users ?? []).map((user: User) => ({
    userName: user.UserName ?? '',
    userId: user.UserId ?? '',
    arn: user.Arn ?? '',
    path: user.Path ?? '',
    createDate: user.CreateDate?.toISOString() ?? null,
    passwordLastUsed: user.PasswordLastUsed?.toISOString() ?? null,
  }))

  return {
    users,
    isTruncated: response.IsTruncated ?? false,
    marker: response.Marker ?? null,
    count: users.length,
  }
}

export async function getUser(client: IAMClient, userName?: string | null, signal?: AbortSignal) {
  const command = new GetUserCommand(userName ? { UserName: userName } : {})
  const response = await client.send(command, { abortSignal: signal })
  const user = response.User

  return {
    userName: user?.UserName ?? '',
    userId: user?.UserId ?? '',
    arn: user?.Arn ?? '',
    path: user?.Path ?? '',
    createDate: user?.CreateDate?.toISOString() ?? null,
    passwordLastUsed: user?.PasswordLastUsed?.toISOString() ?? null,
    permissionsBoundaryArn: user?.PermissionsBoundary?.PermissionsBoundaryArn ?? null,
    tags: mapTags(user?.Tags),
  }
}

export async function createUser(
  client: IAMClient,
  userName: string,
  path?: string | null,
  permissionsBoundary?: string | null,
  tags?: string | null,
  signal?: AbortSignal
) {
  const userTags = parseTags(tags)
  const command = new CreateUserCommand({
    UserName: userName,
    ...(path ? { Path: path } : {}),
    ...(permissionsBoundary ? { PermissionsBoundary: permissionsBoundary } : {}),
    ...(userTags ? { Tags: userTags } : {}),
  })

  const response = await client.send(command, { abortSignal: signal })
  const user = response.User

  return {
    userName: user?.UserName ?? '',
    userId: user?.UserId ?? '',
    arn: user?.Arn ?? '',
    path: user?.Path ?? '',
    createDate: user?.CreateDate?.toISOString() ?? null,
    permissionsBoundaryArn: user?.PermissionsBoundary?.PermissionsBoundaryArn ?? null,
    tags: mapTags(user?.Tags),
  }
}

export async function deleteUser(client: IAMClient, userName: string, signal?: AbortSignal) {
  const command = new DeleteUserCommand({ UserName: userName })
  await client.send(command, { abortSignal: signal })
}

export async function listRoles(
  client: IAMClient,
  pathPrefix?: string | null,
  maxItems?: number | null,
  marker?: string | null,
  signal?: AbortSignal
) {
  const command = new ListRolesCommand({
    ...(pathPrefix ? { PathPrefix: pathPrefix } : {}),
    ...(maxItems ? { MaxItems: maxItems } : {}),
    ...(marker ? { Marker: marker } : {}),
  })

  const response = await client.send(command, { abortSignal: signal })
  const roles = (response.Roles ?? []).map((role: Role) => ({
    roleName: role.RoleName ?? '',
    roleId: role.RoleId ?? '',
    arn: role.Arn ?? '',
    path: role.Path ?? '',
    createDate: role.CreateDate?.toISOString() ?? null,
    description: role.Description ?? null,
    maxSessionDuration: role.MaxSessionDuration ?? null,
  }))

  return {
    roles,
    isTruncated: response.IsTruncated ?? false,
    marker: response.Marker ?? null,
    count: roles.length,
  }
}

export async function getRole(client: IAMClient, roleName: string, signal?: AbortSignal) {
  const command = new GetRoleCommand({ RoleName: roleName })
  const response = await client.send(command, { abortSignal: signal })
  const role = response.Role

  let policyDocument: string | null = null
  if (role?.AssumeRolePolicyDocument) {
    try {
      policyDocument = decodeURIComponent(role.AssumeRolePolicyDocument)
    } catch {
      policyDocument = role.AssumeRolePolicyDocument
    }
  }

  return {
    roleName: role?.RoleName ?? '',
    roleId: role?.RoleId ?? '',
    arn: role?.Arn ?? '',
    path: role?.Path ?? '',
    createDate: role?.CreateDate?.toISOString() ?? null,
    description: role?.Description ?? null,
    maxSessionDuration: role?.MaxSessionDuration ?? null,
    assumeRolePolicyDocument: policyDocument,
    roleLastUsedDate: role?.RoleLastUsed?.LastUsedDate?.toISOString() ?? null,
    roleLastUsedRegion: role?.RoleLastUsed?.Region ?? null,
    permissionsBoundaryArn: role?.PermissionsBoundary?.PermissionsBoundaryArn ?? null,
    tags: mapTags(role?.Tags),
  }
}

export async function createRole(
  client: IAMClient,
  roleName: string,
  assumeRolePolicyDocument: string,
  description?: string | null,
  path?: string | null,
  maxSessionDuration?: number | null,
  permissionsBoundary?: string | null,
  tags?: string | null,
  signal?: AbortSignal
) {
  const roleTags = parseTags(tags)
  const command = new CreateRoleCommand({
    RoleName: roleName,
    AssumeRolePolicyDocument: assumeRolePolicyDocument,
    ...(description ? { Description: description } : {}),
    ...(path ? { Path: path } : {}),
    ...(maxSessionDuration ? { MaxSessionDuration: maxSessionDuration } : {}),
    ...(permissionsBoundary ? { PermissionsBoundary: permissionsBoundary } : {}),
    ...(roleTags ? { Tags: roleTags } : {}),
  })

  const response = await client.send(command, { abortSignal: signal })
  const role = response.Role

  return {
    roleName: role?.RoleName ?? '',
    roleId: role?.RoleId ?? '',
    arn: role?.Arn ?? '',
    path: role?.Path ?? '',
    createDate: role?.CreateDate?.toISOString() ?? null,
    permissionsBoundaryArn: role?.PermissionsBoundary?.PermissionsBoundaryArn ?? null,
    tags: mapTags(role?.Tags),
  }
}

export async function deleteRole(client: IAMClient, roleName: string, signal?: AbortSignal) {
  const command = new DeleteRoleCommand({ RoleName: roleName })
  await client.send(command, { abortSignal: signal })
}

export async function attachUserPolicy(
  client: IAMClient,
  userName: string,
  policyArn: string,
  signal?: AbortSignal
) {
  const command = new AttachUserPolicyCommand({
    UserName: userName,
    PolicyArn: policyArn,
  })
  await client.send(command, { abortSignal: signal })
}

export async function detachUserPolicy(
  client: IAMClient,
  userName: string,
  policyArn: string,
  signal?: AbortSignal
) {
  const command = new DetachUserPolicyCommand({
    UserName: userName,
    PolicyArn: policyArn,
  })
  await client.send(command, { abortSignal: signal })
}

export async function attachRolePolicy(
  client: IAMClient,
  roleName: string,
  policyArn: string,
  signal?: AbortSignal
) {
  const command = new AttachRolePolicyCommand({
    RoleName: roleName,
    PolicyArn: policyArn,
  })
  await client.send(command, { abortSignal: signal })
}

export async function detachRolePolicy(
  client: IAMClient,
  roleName: string,
  policyArn: string,
  signal?: AbortSignal
) {
  const command = new DetachRolePolicyCommand({
    RoleName: roleName,
    PolicyArn: policyArn,
  })
  await client.send(command, { abortSignal: signal })
}

export async function listPolicies(
  client: IAMClient,
  scope?: PolicyScopeType | null,
  onlyAttached?: boolean | null,
  pathPrefix?: string | null,
  maxItems?: number | null,
  marker?: string | null,
  policyUsageFilter?: PolicyUsageType | null,
  signal?: AbortSignal
) {
  const command = new ListPoliciesCommand({
    ...(scope ? { Scope: scope } : {}),
    ...(policyUsageFilter ? { PolicyUsageFilter: policyUsageFilter } : {}),
    ...(onlyAttached != null ? { OnlyAttached: onlyAttached } : {}),
    ...(pathPrefix ? { PathPrefix: pathPrefix } : {}),
    ...(maxItems ? { MaxItems: maxItems } : {}),
    ...(marker ? { Marker: marker } : {}),
  })

  const response = await client.send(command, { abortSignal: signal })
  const policies = (response.Policies ?? []).map((policy: Policy) => ({
    policyName: policy.PolicyName ?? '',
    policyId: policy.PolicyId ?? '',
    arn: policy.Arn ?? '',
    path: policy.Path ?? '',
    attachmentCount: policy.AttachmentCount ?? 0,
    isAttachable: policy.IsAttachable ?? false,
    createDate: policy.CreateDate?.toISOString() ?? null,
    updateDate: policy.UpdateDate?.toISOString() ?? null,
    defaultVersionId: policy.DefaultVersionId ?? null,
    permissionsBoundaryUsageCount: policy.PermissionsBoundaryUsageCount ?? 0,
  }))

  return {
    policies,
    isTruncated: response.IsTruncated ?? false,
    marker: response.Marker ?? null,
    count: policies.length,
  }
}

export async function createAccessKey(
  client: IAMClient,
  userName?: string | null,
  signal?: AbortSignal
) {
  const command = new CreateAccessKeyCommand({
    ...(userName ? { UserName: userName } : {}),
  })

  const response = await client.send(command, { abortSignal: signal })
  const key = response.AccessKey

  return {
    accessKeyId: key?.AccessKeyId ?? '',
    secretAccessKey: key?.SecretAccessKey ?? '',
    userName: key?.UserName ?? '',
    status: key?.Status ?? '',
    createDate: key?.CreateDate?.toISOString() ?? null,
  }
}

export async function deleteAccessKey(
  client: IAMClient,
  accessKeyIdToDelete: string,
  userName?: string | null,
  signal?: AbortSignal
) {
  const command = new DeleteAccessKeyCommand({
    AccessKeyId: accessKeyIdToDelete,
    ...(userName ? { UserName: userName } : {}),
  })
  await client.send(command, { abortSignal: signal })
}

function mapGroup(group: Group) {
  return {
    groupName: group.GroupName ?? '',
    groupId: group.GroupId ?? '',
    arn: group.Arn ?? '',
    path: group.Path ?? '',
    createDate: group.CreateDate?.toISOString() ?? null,
  }
}

/** The optional pagination fields every IAM list action accepts. */
interface IAMPageOptions {
  maxItems?: number | null
  marker?: string | null
}

function pageInput(page: IAMPageOptions) {
  return {
    ...(page.maxItems ? { MaxItems: page.maxItems } : {}),
    ...(page.marker ? { Marker: page.marker } : {}),
  }
}

function pageOutput(response: { IsTruncated?: boolean; Marker?: string }) {
  return { isTruncated: response.IsTruncated ?? false, marker: response.Marker ?? null }
}

export async function listGroups(
  client: IAMClient,
  pathPrefix?: string | null,
  maxItems?: number | null,
  marker?: string | null,
  signal?: AbortSignal
) {
  const command = new ListGroupsCommand({
    ...(pathPrefix ? { PathPrefix: pathPrefix } : {}),
    ...(maxItems ? { MaxItems: maxItems } : {}),
    ...(marker ? { Marker: marker } : {}),
  })

  const response = await client.send(command, { abortSignal: signal })
  const groups = (response.Groups ?? []).map(mapGroup)

  return {
    groups,
    isTruncated: response.IsTruncated ?? false,
    marker: response.Marker ?? null,
    count: groups.length,
  }
}

export async function addUserToGroup(
  client: IAMClient,
  userName: string,
  groupName: string,
  signal?: AbortSignal
) {
  const command = new AddUserToGroupCommand({
    UserName: userName,
    GroupName: groupName,
  })
  await client.send(command, { abortSignal: signal })
}

export async function removeUserFromGroup(
  client: IAMClient,
  userName: string,
  groupName: string,
  signal?: AbortSignal
) {
  const command = new RemoveUserFromGroupCommand({
    UserName: userName,
    GroupName: groupName,
  })
  await client.send(command, { abortSignal: signal })
}

export async function listAttachedRolePolicies(
  client: IAMClient,
  roleName: string,
  pathPrefix?: string | null,
  maxItems?: number | null,
  marker?: string | null,
  signal?: AbortSignal
) {
  const command = new ListAttachedRolePoliciesCommand({
    RoleName: roleName,
    ...(pathPrefix ? { PathPrefix: pathPrefix } : {}),
    ...(maxItems ? { MaxItems: maxItems } : {}),
    ...(marker ? { Marker: marker } : {}),
  })

  const response = await client.send(command, { abortSignal: signal })
  const attachedPolicies = (response.AttachedPolicies ?? []).map((p: AttachedPolicy) => ({
    policyName: p.PolicyName ?? '',
    policyArn: p.PolicyArn ?? '',
  }))

  return {
    attachedPolicies,
    isTruncated: response.IsTruncated ?? false,
    marker: response.Marker ?? null,
    count: attachedPolicies.length,
  }
}

export async function listAttachedUserPolicies(
  client: IAMClient,
  userName: string,
  pathPrefix?: string | null,
  maxItems?: number | null,
  marker?: string | null,
  signal?: AbortSignal
) {
  const command = new ListAttachedUserPoliciesCommand({
    UserName: userName,
    ...(pathPrefix ? { PathPrefix: pathPrefix } : {}),
    ...(maxItems ? { MaxItems: maxItems } : {}),
    ...(marker ? { Marker: marker } : {}),
  })

  const response = await client.send(command, { abortSignal: signal })
  const attachedPolicies = (response.AttachedPolicies ?? []).map((p: AttachedPolicy) => ({
    policyName: p.PolicyName ?? '',
    policyArn: p.PolicyArn ?? '',
  }))

  return {
    attachedPolicies,
    isTruncated: response.IsTruncated ?? false,
    marker: response.Marker ?? null,
    count: attachedPolicies.length,
  }
}

function mapMatchedStatements(statements: Statement[] | undefined) {
  return (statements ?? []).map((s) => ({
    sourcePolicyId: s.SourcePolicyId ?? '',
    sourcePolicyType: s.SourcePolicyType ?? '',
  }))
}

/**
 * Projects the per-resource half of a simulation result. AWS reports one
 * `EvaluationResult` per action no matter how many resource ARNs were supplied, so this
 * is the only place a caller can learn what was decided for an individual ARN. When
 * concrete `ResourceArns` are supplied, missing context values are reported here rather
 * than on the aggregate result.
 */
function mapResourceSpecificResults(results: ResourceSpecificResult[] | undefined) {
  return (results ?? []).map((r) => ({
    evalResourceName: r.EvalResourceName ?? '',
    evalResourceDecision: r.EvalResourceDecision ?? '',
    matchedStatements: mapMatchedStatements(r.MatchedStatements),
    missingContextValues: (r.MissingContextValues ?? []).map((v) => String(v)),
    permissionsBoundaryAllowed:
      r.PermissionsBoundaryDecisionDetail?.AllowedByPermissionsBoundary ?? null,
  }))
}

export interface SimulatePrincipalPolicyOptions {
  policySourceArn: string
  actionNames: string
  resourceArns?: string | null
  contextEntries?: IAMSimulateContextEntry[] | null
  maxResults?: number | null
  marker?: string | null
}

export async function simulatePrincipalPolicy(
  client: IAMClient,
  options: SimulatePrincipalPolicyOptions,
  signal?: AbortSignal
) {
  const actions = options.actionNames
    .split(',')
    .map((a) => a.trim())
    .filter(Boolean)
  const resources = options.resourceArns
    ? options.resourceArns
        .split(',')
        .map((r) => r.trim())
        .filter(Boolean)
    : ['*']

  const contextEntries: ContextEntry[] = (options.contextEntries ?? []).map((entry) => ({
    ContextKeyName: entry.contextKeyName,
    ContextKeyValues: entry.contextKeyValues,
    ContextKeyType: entry.contextKeyType,
  }))

  const command = new SimulatePrincipalPolicyCommand({
    PolicySourceArn: options.policySourceArn,
    ActionNames: actions,
    ResourceArns: resources,
    ...(contextEntries.length > 0 ? { ContextEntries: contextEntries } : {}),
    ...(options.maxResults ? { MaxItems: options.maxResults } : {}),
    ...(options.marker ? { Marker: options.marker } : {}),
  })

  const response = await client.send(command, { abortSignal: signal })
  const evaluationResults = (response.EvaluationResults ?? []).map((r) => ({
    evalActionName: r.EvalActionName ?? '',
    evalResourceName: r.EvalResourceName ?? '',
    evalDecision: r.EvalDecision ?? '',
    matchedStatements: mapMatchedStatements(r.MatchedStatements),
    missingContextValues: (r.MissingContextValues ?? []).map((v) => String(v)),
    permissionsBoundaryAllowed:
      r.PermissionsBoundaryDecisionDetail?.AllowedByPermissionsBoundary ?? null,
    resourceSpecificResults: mapResourceSpecificResults(r.ResourceSpecificResults),
  }))

  return {
    evaluationResults,
    isTruncated: response.IsTruncated ?? false,
    marker: response.Marker ?? null,
    count: evaluationResults.length,
  }
}

export async function getPolicy(client: IAMClient, policyArn: string, signal?: AbortSignal) {
  const command = new GetPolicyCommand({ PolicyArn: policyArn })
  const response = await client.send(command, { abortSignal: signal })
  const policy = response.Policy

  return {
    policyName: policy?.PolicyName ?? '',
    policyId: policy?.PolicyId ?? '',
    arn: policy?.Arn ?? '',
    path: policy?.Path ?? '',
    attachmentCount: policy?.AttachmentCount ?? 0,
    isAttachable: policy?.IsAttachable ?? false,
    createDate: policy?.CreateDate?.toISOString() ?? null,
    updateDate: policy?.UpdateDate?.toISOString() ?? null,
    description: policy?.Description ?? null,
    defaultVersionId: policy?.DefaultVersionId ?? null,
    permissionsBoundaryUsageCount: policy?.PermissionsBoundaryUsageCount ?? 0,
    tags: mapTags(policy?.Tags),
  }
}

export async function listAccessKeys(
  client: IAMClient,
  userName?: string | null,
  maxItems?: number | null,
  marker?: string | null,
  signal?: AbortSignal
) {
  const command = new ListAccessKeysCommand({
    ...(userName ? { UserName: userName } : {}),
    ...(maxItems ? { MaxItems: maxItems } : {}),
    ...(marker ? { Marker: marker } : {}),
  })

  const response = await client.send(command, { abortSignal: signal })
  const accessKeys = (response.AccessKeyMetadata ?? []).map((key: AccessKeyMetadata) => ({
    accessKeyId: key.AccessKeyId ?? '',
    userName: key.UserName ?? '',
    status: key.Status ?? '',
    createDate: key.CreateDate?.toISOString() ?? null,
  }))

  return {
    accessKeys,
    isTruncated: response.IsTruncated ?? false,
    marker: response.Marker ?? null,
    count: accessKeys.length,
  }
}

export async function updateAccessKey(
  client: IAMClient,
  accessKeyIdToUpdate: string,
  status: StatusType,
  userName?: string | null,
  signal?: AbortSignal
) {
  const command = new UpdateAccessKeyCommand({
    AccessKeyId: accessKeyIdToUpdate,
    Status: status,
    ...(userName ? { UserName: userName } : {}),
  })
  await client.send(command, { abortSignal: signal })
}

export async function listGroupsForUser(
  client: IAMClient,
  userName: string,
  page: IAMPageOptions,
  signal?: AbortSignal
) {
  const command = new ListGroupsForUserCommand({ UserName: userName, ...pageInput(page) })
  const response = await client.send(command, { abortSignal: signal })
  const groups = (response.Groups ?? []).map(mapGroup)
  return { groups, ...pageOutput(response), count: groups.length }
}

export async function deleteLoginProfile(
  client: IAMClient,
  userName: string,
  signal?: AbortSignal
) {
  await client.send(new DeleteLoginProfileCommand({ UserName: userName }), {
    abortSignal: signal,
  })
}

export async function listMfaDevices(
  client: IAMClient,
  userName: string | null | undefined,
  page: IAMPageOptions,
  signal?: AbortSignal
) {
  const command = new ListMFADevicesCommand({
    ...(userName ? { UserName: userName } : {}),
    ...pageInput(page),
  })
  const response = await client.send(command, { abortSignal: signal })
  const mfaDevices = (response.MFADevices ?? []).map((device) => ({
    userName: device.UserName ?? '',
    serialNumber: device.SerialNumber ?? '',
    enableDate: device.EnableDate?.toISOString() ?? null,
  }))
  return { mfaDevices, ...pageOutput(response), count: mfaDevices.length }
}

export async function deactivateMfaDevice(
  client: IAMClient,
  userName: string,
  serialNumber: string,
  signal?: AbortSignal
) {
  const command = new DeactivateMFADeviceCommand({
    UserName: userName,
    SerialNumber: serialNumber,
  })
  await client.send(command, { abortSignal: signal })
}

export async function deleteVirtualMfaDevice(
  client: IAMClient,
  serialNumber: string,
  signal?: AbortSignal
) {
  await client.send(new DeleteVirtualMFADeviceCommand({ SerialNumber: serialNumber }), {
    abortSignal: signal,
  })
}

/**
 * Lists the account's virtual MFA devices. The seed and QR code AWS can return are never
 * mapped; `userName`/`userArn` are null for a device not assigned to a user.
 */
export async function listVirtualMfaDevices(
  client: IAMClient,
  assignmentStatus: AssignmentStatusType | null | undefined,
  page: IAMPageOptions,
  signal?: AbortSignal
) {
  const command = new ListVirtualMFADevicesCommand({
    ...(assignmentStatus ? { AssignmentStatus: assignmentStatus } : {}),
    ...pageInput(page),
  })
  const response = await client.send(command, { abortSignal: signal })
  const virtualMfaDevices = (response.VirtualMFADevices ?? []).map((device) => ({
    serialNumber: device.SerialNumber ?? '',
    enableDate: device.EnableDate?.toISOString() ?? null,
    userName: device.User?.UserName ?? null,
    userArn: device.User?.Arn ?? null,
  }))
  return { virtualMfaDevices, ...pageOutput(response), count: virtualMfaDevices.length }
}

export async function deleteUserPermissionsBoundary(
  client: IAMClient,
  userName: string,
  signal?: AbortSignal
) {
  await client.send(new DeleteUserPermissionsBoundaryCommand({ UserName: userName }), {
    abortSignal: signal,
  })
}

export async function listUserPolicies(
  client: IAMClient,
  userName: string,
  page: IAMPageOptions,
  signal?: AbortSignal
) {
  const command = new ListUserPoliciesCommand({ UserName: userName, ...pageInput(page) })
  const response = await client.send(command, { abortSignal: signal })
  const policyNames = response.PolicyNames ?? []
  return { policyNames, ...pageOutput(response), count: policyNames.length }
}

export async function deleteUserPolicy(
  client: IAMClient,
  userName: string,
  policyName: string,
  signal?: AbortSignal
) {
  const command = new DeleteUserPolicyCommand({ UserName: userName, PolicyName: policyName })
  await client.send(command, { abortSignal: signal })
}

export async function listSigningCertificates(
  client: IAMClient,
  userName: string | null | undefined,
  page: IAMPageOptions,
  signal?: AbortSignal
) {
  const command = new ListSigningCertificatesCommand({
    ...(userName ? { UserName: userName } : {}),
    ...pageInput(page),
  })
  const response = await client.send(command, { abortSignal: signal })
  const certificates = (response.Certificates ?? []).map((certificate) => ({
    userName: certificate.UserName ?? '',
    certificateId: certificate.CertificateId ?? '',
    status: certificate.Status ?? '',
    uploadDate: certificate.UploadDate?.toISOString() ?? null,
  }))
  return { certificates, ...pageOutput(response), count: certificates.length }
}

export async function deleteSigningCertificate(
  client: IAMClient,
  userName: string,
  certificateId: string,
  signal?: AbortSignal
) {
  const command = new DeleteSigningCertificateCommand({
    UserName: userName,
    CertificateId: certificateId,
  })
  await client.send(command, { abortSignal: signal })
}

export async function listSshPublicKeys(
  client: IAMClient,
  userName: string | null | undefined,
  page: IAMPageOptions,
  signal?: AbortSignal
) {
  const command = new ListSSHPublicKeysCommand({
    ...(userName ? { UserName: userName } : {}),
    ...pageInput(page),
  })
  const response = await client.send(command, { abortSignal: signal })
  const sshPublicKeys = (response.SSHPublicKeys ?? []).map((key) => ({
    userName: key.UserName ?? '',
    sshPublicKeyId: key.SSHPublicKeyId ?? '',
    status: key.Status ?? '',
    uploadDate: key.UploadDate?.toISOString() ?? null,
  }))
  return { sshPublicKeys, ...pageOutput(response), count: sshPublicKeys.length }
}

export async function deleteSshPublicKey(
  client: IAMClient,
  userName: string,
  sshPublicKeyId: string,
  signal?: AbortSignal
) {
  const command = new DeleteSSHPublicKeyCommand({
    UserName: userName,
    SSHPublicKeyId: sshPublicKeyId,
  })
  await client.send(command, { abortSignal: signal })
}

/** `allUsers` lists every user's credentials; AWS rejects it together with `userName`. */
export async function listServiceSpecificCredentials(
  client: IAMClient,
  scope: {
    userName?: string | null
    allUsers?: boolean | null
    serviceName?: string | null
  },
  page: IAMPageOptions,
  signal?: AbortSignal
) {
  const command = new ListServiceSpecificCredentialsCommand({
    ...(scope.userName ? { UserName: scope.userName } : {}),
    ...(scope.allUsers ? { AllUsers: true } : {}),
    ...(scope.serviceName ? { ServiceName: scope.serviceName } : {}),
    ...pageInput(page),
  })
  const response = await client.send(command, { abortSignal: signal })
  const serviceSpecificCredentials = (response.ServiceSpecificCredentials ?? []).map(
    (credential) => ({
      userName: credential.UserName ?? '',
      serviceName: credential.ServiceName ?? '',
      serviceUserName: credential.ServiceUserName ?? null,
      serviceCredentialAlias: credential.ServiceCredentialAlias ?? null,
      serviceSpecificCredentialId: credential.ServiceSpecificCredentialId ?? '',
      status: credential.Status ?? '',
      createDate: credential.CreateDate?.toISOString() ?? null,
      expirationDate: credential.ExpirationDate?.toISOString() ?? null,
    })
  )
  return {
    serviceSpecificCredentials,
    ...pageOutput(response),
    count: serviceSpecificCredentials.length,
  }
}

export async function deleteServiceSpecificCredential(
  client: IAMClient,
  userName: string,
  serviceSpecificCredentialId: string,
  signal?: AbortSignal
) {
  const command = new DeleteServiceSpecificCredentialCommand({
    UserName: userName,
    ServiceSpecificCredentialId: serviceSpecificCredentialId,
  })
  await client.send(command, { abortSignal: signal })
}

/**
 * AWS reports `N/A` for the service and region, and no date, when the key has never been used
 * since IAM began tracking it.
 */
export async function getAccessKeyLastUsed(
  client: IAMClient,
  accessKeyId: string,
  signal?: AbortSignal
) {
  const command = new GetAccessKeyLastUsedCommand({ AccessKeyId: accessKeyId })
  const response = await client.send(command, { abortSignal: signal })
  const lastUsed = response.AccessKeyLastUsed
  return {
    userName: response.UserName ?? '',
    lastUsedDate: lastUsed?.LastUsedDate?.toISOString() ?? null,
    serviceName: lastUsed?.ServiceName ?? '',
    region: lastUsed?.Region ?? '',
  }
}
