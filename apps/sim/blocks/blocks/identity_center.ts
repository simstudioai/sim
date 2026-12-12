import { IdentityCenterIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  mapperOperation,
  toolCallArg,
  withSavedCredential,
} from '@/blocks/utils'

export const IdentityCenterBlock: BlockConfig = {
  type: 'identity_center',
  hideFromToolbar: true,
  sunset: { status: 'legacy', replacedBy: 'identity_center_v2' },
  name: 'AWS Identity Center',
  description: 'Manage account access in AWS IAM Identity Center',
  longDescription:
    'Assign and revoke access to AWS accounts via IAM Identity Center (SSO). Assign permission sets to users or groups, create and delete users, add and remove group members, look up users by email, and list accounts and permission sets for access request workflows.',
  docsLink: 'https://docs.sim.ai/integrations/identity_center',
  category: 'tools',
  integrationType: IntegrationType.Security,
  bgColor: 'linear-gradient(45deg, #BD0816 0%, #FF5252 100%)',
  icon: IdentityCenterIcon,
  canvasPresentation: {
    defaultTitle: 'AWS Identity Center',
    sentences: {
      byOperation: {
        list_instances: ['List all instances', { text: 'in', field: 'region' }],
        list_accounts: ['List every account in the organization'],
        describe_account: [{ text: 'Read details of account', field: 'accountId', core: true }],
        list_permission_sets: ['List permission sets', { text: 'in', field: 'region' }],
        get_user: [{ text: 'Look up the user with email', field: 'email', core: true }],
        get_group: [{ text: 'Look up the group named', field: 'displayName', core: true }],
        list_groups: ['List Identity Store groups', { text: 'in', field: 'identityStoreId' }],
        create_account_assignment: [
          { text: 'Grant', field: 'principalId', core: true },
          { text: 'access to account', field: 'accountId', core: true },
        ],
        delete_account_assignment: [
          { text: 'Revoke', field: 'principalId', core: true },
          { text: 'access to account', field: 'accountId', core: true },
        ],
        check_assignment_status: [
          { text: 'Check provisioning status of request', field: 'requestId', core: true },
        ],
        check_assignment_deletion_status: [
          { text: 'Check deprovisioning status of request', field: 'requestId', core: true },
        ],
        list_account_assignments: [
          'List account assignments',
          { text: 'for principal', field: 'principalId' },
        ],
        list_assignments_for_account: [
          { text: 'List assignments on account', field: 'accountId', core: true },
          { text: 'for permission set', field: 'permissionSetArn', core: true },
        ],
        describe_user: [{ text: 'Look up the user with ID', field: 'userId', core: true }],
        describe_group: [{ text: 'Look up the group with ID', field: 'groupId', core: true }],
        list_group_memberships: [
          { text: 'List the members of group', field: 'groupId', core: true },
        ],
        list_users: ['List Identity Store users', { text: 'in', field: 'identityStoreId' }],
        create_user: [
          { text: 'Create user', field: 'userName', core: true },
          { text: 'named', field: 'userDisplayName' },
        ],
        delete_user: [{ text: 'Delete the user with ID', field: 'userId', core: true }],
        create_group_membership: [
          { text: 'Add user', field: 'userId', core: true },
          { text: 'to group', field: 'groupId', core: true },
        ],
        delete_group_membership: [
          { text: 'Remove group membership', field: 'membershipId', core: true },
        ],
        list_group_memberships_for_member: [
          { text: 'List the groups of user', field: 'userId', core: true },
        ],
      },
    },
  },
  authMode: AuthMode.ApiKey,
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Instances', id: 'list_instances' },
        { label: 'List Accounts', id: 'list_accounts' },
        { label: 'Describe Account', id: 'describe_account' },
        { label: 'List Permission Sets', id: 'list_permission_sets' },
        { label: 'Get User', id: 'get_user' },
        { label: 'Describe User', id: 'describe_user' },
        { label: 'Get Group', id: 'get_group' },
        { label: 'Describe Group', id: 'describe_group' },
        { label: 'List Groups', id: 'list_groups' },
        { label: 'List Group Memberships', id: 'list_group_memberships' },
        { label: 'Create Account Assignment', id: 'create_account_assignment' },
        { label: 'Delete Account Assignment', id: 'delete_account_assignment' },
        { label: 'Check Assignment Status', id: 'check_assignment_status' },
        { label: 'Check Assignment Deletion Status', id: 'check_assignment_deletion_status' },
        { label: 'List Account Assignments For Principal', id: 'list_account_assignments' },
        { label: 'List Assignments For Account', id: 'list_assignments_for_account' },
        { label: 'List Users', id: 'list_users' },
        { label: 'Create User', id: 'create_user' },
        { label: 'Delete User', id: 'delete_user' },
        { label: 'Add User to Group', id: 'create_group_membership' },
        { label: 'Remove User from Group', id: 'delete_group_membership' },
        { label: 'List Group Memberships For User', id: 'list_group_memberships_for_member' },
      ],
      value: () => 'list_instances',
    },
    {
      id: 'region',
      title: 'AWS Region',
      type: 'short-input',
      placeholder: 'us-east-1',
      required: true,
    },
    {
      id: 'accessKeyId',
      title: 'AWS Access Key ID',
      type: 'short-input',
      placeholder: 'AKIA...',
      password: true,
      required: true,
    },
    {
      id: 'secretAccessKey',
      title: 'AWS Secret Access Key',
      type: 'short-input',
      placeholder: 'Your secret access key',
      password: true,
      required: true,
    },
    {
      id: 'instanceArn',
      title: 'Instance ARN',
      type: 'short-input',
      placeholder: 'arn:aws:sso:::instance/ssoins-...',
      condition: {
        field: 'operation',
        value: [
          'list_instances',
          'list_accounts',
          'get_user',
          'get_group',
          'describe_account',
          'describe_user',
          'describe_group',
          'list_groups',
          'list_group_memberships',
          'list_users',
          'create_user',
          'delete_user',
          'create_group_membership',
          'delete_group_membership',
          'list_group_memberships_for_member',
        ],
        not: true,
      },
      required: {
        field: 'operation',
        value: [
          'list_instances',
          'list_accounts',
          'get_user',
          'get_group',
          'describe_account',
          'describe_user',
          'describe_group',
          'list_groups',
          'list_group_memberships',
          'list_users',
          'create_user',
          'delete_user',
          'create_group_membership',
          'delete_group_membership',
          'list_group_memberships_for_member',
        ],
        not: true,
      },
    },
    {
      id: 'identityStoreId',
      title: 'Identity Store ID',
      type: 'short-input',
      placeholder: 'd-1234567890',
      condition: {
        field: 'operation',
        value: [
          'get_user',
          'get_group',
          'list_groups',
          'describe_user',
          'describe_group',
          'list_group_memberships',
          'list_users',
          'create_user',
          'delete_user',
          'create_group_membership',
          'delete_group_membership',
          'list_group_memberships_for_member',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'get_user',
          'get_group',
          'list_groups',
          'describe_user',
          'describe_group',
          'list_group_memberships',
          'list_users',
          'create_user',
          'delete_user',
          'create_group_membership',
          'delete_group_membership',
          'list_group_memberships_for_member',
        ],
      },
    },
    {
      id: 'email',
      title: 'Email Address',
      type: 'short-input',
      placeholder: 'user@example.com',
      condition: { field: 'operation', value: ['get_user', 'create_user'] },
      required: { field: 'operation', value: 'get_user' },
    },
    {
      id: 'displayName',
      title: 'Group Display Name',
      type: 'short-input',
      placeholder: 'Engineering-Admins',
      condition: { field: 'operation', value: 'get_group' },
      required: { field: 'operation', value: 'get_group' },
    },
    {
      id: 'userId',
      title: 'User ID',
      type: 'short-input',
      placeholder: 'Identity Store user ID',
      condition: {
        field: 'operation',
        value: [
          'describe_user',
          'delete_user',
          'create_group_membership',
          'list_group_memberships_for_member',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'describe_user',
          'delete_user',
          'create_group_membership',
          'list_group_memberships_for_member',
        ],
      },
    },
    {
      id: 'groupId',
      title: 'Group ID',
      type: 'short-input',
      placeholder: 'Identity Store group ID',
      condition: {
        field: 'operation',
        value: ['describe_group', 'list_group_memberships', 'create_group_membership'],
      },
      required: {
        field: 'operation',
        value: ['describe_group', 'list_group_memberships', 'create_group_membership'],
      },
    },
    {
      id: 'membershipId',
      title: 'Membership ID',
      type: 'short-input',
      placeholder: 'Membership ID from List Group Memberships For User',
      condition: { field: 'operation', value: 'delete_group_membership' },
      required: { field: 'operation', value: 'delete_group_membership' },
    },
    {
      id: 'userName',
      title: 'User Name',
      type: 'short-input',
      placeholder: 'jane.doe',
      condition: { field: 'operation', value: 'create_user' },
      required: { field: 'operation', value: 'create_user' },
    },
    {
      id: 'userDisplayName',
      title: 'Display Name',
      type: 'short-input',
      placeholder: 'Jane Doe',
      condition: { field: 'operation', value: 'create_user' },
      required: { field: 'operation', value: 'create_user' },
    },
    {
      id: 'givenName',
      title: 'Given Name',
      type: 'short-input',
      placeholder: 'Jane',
      condition: { field: 'operation', value: 'create_user' },
      required: { field: 'operation', value: 'create_user' },
    },
    {
      id: 'familyName',
      title: 'Family Name',
      type: 'short-input',
      placeholder: 'Doe',
      condition: { field: 'operation', value: 'create_user' },
      required: { field: 'operation', value: 'create_user' },
    },
    {
      id: 'title',
      title: 'Job Title',
      type: 'short-input',
      placeholder: 'Software Engineer',
      condition: { field: 'operation', value: 'create_user' },
      required: false,
      mode: 'advanced',
    },
    {
      id: 'accountId',
      title: 'AWS Account ID',
      type: 'short-input',
      placeholder: '123456789012',
      condition: {
        field: 'operation',
        value: [
          'create_account_assignment',
          'delete_account_assignment',
          'describe_account',
          'list_assignments_for_account',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'create_account_assignment',
          'delete_account_assignment',
          'describe_account',
          'list_assignments_for_account',
        ],
      },
    },
    {
      id: 'permissionSetArn',
      title: 'Permission Set ARN',
      type: 'short-input',
      placeholder: 'arn:aws:sso:::permissionSet/ssoins-.../ps-...',
      condition: {
        field: 'operation',
        value: [
          'create_account_assignment',
          'delete_account_assignment',
          'list_assignments_for_account',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'create_account_assignment',
          'delete_account_assignment',
          'list_assignments_for_account',
        ],
      },
    },
    {
      id: 'principalType',
      title: 'Principal Type',
      type: 'dropdown',
      options: [
        { label: 'User', id: 'USER' },
        { label: 'Group', id: 'GROUP' },
      ],
      value: () => 'USER',
      condition: {
        field: 'operation',
        value: [
          'create_account_assignment',
          'delete_account_assignment',
          'list_account_assignments',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'create_account_assignment',
          'delete_account_assignment',
          'list_account_assignments',
        ],
      },
    },
    {
      id: 'principalId',
      title: 'Principal ID',
      type: 'short-input',
      placeholder: 'Identity Store user or group ID',
      condition: {
        field: 'operation',
        value: [
          'create_account_assignment',
          'delete_account_assignment',
          'list_account_assignments',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'create_account_assignment',
          'delete_account_assignment',
          'list_account_assignments',
        ],
      },
    },
    {
      id: 'filterAccountId',
      title: 'Filter by AWS Account ID',
      type: 'short-input',
      placeholder: '123456789012',
      condition: { field: 'operation', value: 'list_account_assignments' },
      required: false,
      mode: 'advanced',
    },
    {
      id: 'requestId',
      title: 'Request ID',
      type: 'short-input',
      placeholder: 'Request ID from Create or Delete Assignment',
      condition: {
        field: 'operation',
        value: ['check_assignment_status', 'check_assignment_deletion_status'],
      },
      required: {
        field: 'operation',
        value: ['check_assignment_status', 'check_assignment_deletion_status'],
      },
    },
    {
      id: 'maxResults',
      title: 'Max Results',
      type: 'short-input',
      placeholder: '1-100 (List Accounts allows at most 20)',
      condition: {
        field: 'operation',
        value: [
          'list_instances',
          'list_accounts',
          'list_permission_sets',
          'list_account_assignments',
          'list_assignments_for_account',
          'list_groups',
          'list_group_memberships',
          'list_users',
          'list_group_memberships_for_member',
        ],
      },
      required: false,
      mode: 'advanced',
    },
    {
      id: 'nextToken',
      title: 'Pagination Token',
      type: 'short-input',
      placeholder: 'Next page token from previous request',
      condition: {
        field: 'operation',
        value: [
          'list_instances',
          'list_accounts',
          'list_permission_sets',
          'list_account_assignments',
          'list_assignments_for_account',
          'list_groups',
          'list_group_memberships',
          'list_users',
          'list_group_memberships_for_member',
        ],
      },
      required: false,
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'identity_center_list_instances',
      'identity_center_list_accounts',
      'identity_center_describe_account',
      'identity_center_list_permission_sets',
      'identity_center_get_user',
      'identity_center_describe_user',
      'identity_center_get_group',
      'identity_center_describe_group',
      'identity_center_list_groups',
      'identity_center_list_group_memberships',
      'identity_center_create_account_assignment',
      'identity_center_delete_account_assignment',
      'identity_center_check_assignment_status',
      'identity_center_check_assignment_deletion_status',
      'identity_center_list_account_assignments',
      'identity_center_list_assignments_for_account',
      'identity_center_list_users',
      'identity_center_create_user',
      'identity_center_delete_user',
      'identity_center_create_group_membership',
      'identity_center_delete_group_membership',
      'identity_center_list_group_memberships_for_member',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'list_instances':
            return 'identity_center_list_instances'
          case 'list_accounts':
            return 'identity_center_list_accounts'
          case 'describe_account':
            return 'identity_center_describe_account'
          case 'list_permission_sets':
            return 'identity_center_list_permission_sets'
          case 'get_user':
            return 'identity_center_get_user'
          case 'describe_user':
            return 'identity_center_describe_user'
          case 'get_group':
            return 'identity_center_get_group'
          case 'describe_group':
            return 'identity_center_describe_group'
          case 'list_groups':
            return 'identity_center_list_groups'
          case 'list_group_memberships':
            return 'identity_center_list_group_memberships'
          case 'create_account_assignment':
            return 'identity_center_create_account_assignment'
          case 'delete_account_assignment':
            return 'identity_center_delete_account_assignment'
          case 'check_assignment_status':
            return 'identity_center_check_assignment_status'
          case 'check_assignment_deletion_status':
            return 'identity_center_check_assignment_deletion_status'
          case 'list_account_assignments':
            return 'identity_center_list_account_assignments'
          case 'list_assignments_for_account':
            return 'identity_center_list_assignments_for_account'
          case 'list_users':
            return 'identity_center_list_users'
          case 'create_user':
            return 'identity_center_create_user'
          case 'delete_user':
            return 'identity_center_delete_user'
          case 'create_group_membership':
            return 'identity_center_create_group_membership'
          case 'delete_group_membership':
            return 'identity_center_delete_group_membership'
          case 'list_group_memberships_for_member':
            return 'identity_center_list_group_memberships_for_member'
          default:
            throw new Error(`Invalid Identity Center operation: ${params.operation}`)
        }
      },
      params: (params, context) => {
        const { maxResults, ...rest } = params

        const connectionConfig = {
          region: rest.region,
          accessKeyId: rest.accessKeyId,
          secretAccessKey: rest.secretAccessKey,
        }

        const result: Record<string, unknown> = { ...connectionConfig }

        switch (mapperOperation(params, context)) {
          case 'list_instances':
            if (maxResults) {
              const parsed = Number.parseInt(String(maxResults), 10)
              if (!Number.isNaN(parsed)) result.maxResults = parsed
            }
            if (rest.nextToken) result.nextToken = rest.nextToken
            break
          case 'list_accounts':
            if (maxResults) {
              const parsed = Number.parseInt(String(maxResults), 10)
              if (!Number.isNaN(parsed)) result.maxResults = parsed
            }
            if (rest.nextToken) result.nextToken = rest.nextToken
            break
          case 'describe_account':
            result.accountId = rest.accountId
            break
          case 'list_permission_sets':
            result.instanceArn = rest.instanceArn
            if (maxResults) {
              const parsed = Number.parseInt(String(maxResults), 10)
              if (!Number.isNaN(parsed)) result.maxResults = parsed
            }
            if (rest.nextToken) result.nextToken = rest.nextToken
            break
          case 'get_user':
            result.identityStoreId = rest.identityStoreId
            result.email = rest.email
            break
          case 'describe_user':
            result.identityStoreId = rest.identityStoreId
            result.userId = rest.userId
            break
          case 'get_group':
            result.identityStoreId = rest.identityStoreId
            result.displayName = rest.displayName
            break
          case 'describe_group':
            result.identityStoreId = rest.identityStoreId
            result.groupId = rest.groupId
            break
          case 'list_group_memberships':
            result.identityStoreId = rest.identityStoreId
            result.groupId = rest.groupId
            if (maxResults) {
              const parsed = Number.parseInt(String(maxResults), 10)
              if (!Number.isNaN(parsed)) result.maxResults = parsed
            }
            if (rest.nextToken) result.nextToken = rest.nextToken
            break
          case 'list_groups':
            result.identityStoreId = rest.identityStoreId
            if (maxResults) {
              const parsed = Number.parseInt(String(maxResults), 10)
              if (!Number.isNaN(parsed)) result.maxResults = parsed
            }
            if (rest.nextToken) result.nextToken = rest.nextToken
            break
          case 'create_account_assignment':
          case 'delete_account_assignment':
            result.instanceArn = rest.instanceArn
            result.accountId = rest.accountId
            result.permissionSetArn = rest.permissionSetArn
            result.principalType = rest.principalType
            result.principalId = rest.principalId
            break
          case 'check_assignment_status':
          case 'check_assignment_deletion_status':
            result.instanceArn = rest.instanceArn
            result.requestId = rest.requestId
            break
          case 'list_account_assignments':
            result.instanceArn = rest.instanceArn
            result.principalId = rest.principalId
            result.principalType = rest.principalType
            result.accountId =
              rest.filterAccountId || toolCallArg(context, rest.accountId) || undefined
            if (maxResults) {
              const parsed = Number.parseInt(String(maxResults), 10)
              if (!Number.isNaN(parsed)) result.maxResults = parsed
            }
            if (rest.nextToken) result.nextToken = rest.nextToken
            break
          case 'list_assignments_for_account':
            result.instanceArn = rest.instanceArn
            result.accountId = rest.accountId
            result.permissionSetArn = rest.permissionSetArn
            if (maxResults) {
              const parsed = Number.parseInt(String(maxResults), 10)
              if (!Number.isNaN(parsed)) result.maxResults = parsed
            }
            if (rest.nextToken) result.nextToken = rest.nextToken
            break
          case 'list_users':
            result.identityStoreId = rest.identityStoreId
            if (maxResults) {
              const parsed = Number.parseInt(String(maxResults), 10)
              if (!Number.isNaN(parsed)) result.maxResults = parsed
            }
            if (rest.nextToken) result.nextToken = rest.nextToken
            break
          case 'list_group_memberships_for_member':
            result.identityStoreId = rest.identityStoreId
            result.userId = rest.userId
            if (maxResults) {
              const parsed = Number.parseInt(String(maxResults), 10)
              if (!Number.isNaN(parsed)) result.maxResults = parsed
            }
            if (rest.nextToken) result.nextToken = rest.nextToken
            break
          case 'create_user':
            result.identityStoreId = rest.identityStoreId
            result.userName = rest.userName
            result.displayName = blockFieldOrToolArg(
              context,
              rest.userDisplayName,
              rest.displayName
            )
            result.givenName = rest.givenName
            result.familyName = rest.familyName
            result.email = rest.email || undefined
            result.title = rest.title || undefined
            break
          case 'delete_user':
            result.identityStoreId = rest.identityStoreId
            result.userId = rest.userId
            break
          case 'create_group_membership':
            result.identityStoreId = rest.identityStoreId
            result.groupId = rest.groupId
            result.userId = rest.userId
            break
          case 'delete_group_membership':
            result.identityStoreId = rest.identityStoreId
            result.membershipId = rest.membershipId
            break
        }

        return result
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Identity Center operation to perform' },
    region: { type: 'string', description: 'AWS region' },
    accessKeyId: { type: 'string', description: 'AWS access key ID' },
    secretAccessKey: { type: 'string', description: 'AWS secret access key' },
    instanceArn: { type: 'string', description: 'Identity Center instance ARN' },
    identityStoreId: { type: 'string', description: 'Identity Store ID' },
    email: {
      type: 'string',
      description:
        'User email address (the lookup key for get_user, the primary email for create_user)',
    },
    displayName: {
      type: 'string',
      description:
        'Group display name (Get Group), or the new user display name on Create User tool calls',
    },
    accountId: { type: 'string', description: 'AWS account ID' },
    permissionSetArn: { type: 'string', description: 'Permission set ARN' },
    principalType: { type: 'string', description: 'Principal type: USER or GROUP' },
    principalId: { type: 'string', description: 'Identity Store user or group ID' },
    userId: { type: 'string', description: 'Identity Store user ID' },
    groupId: { type: 'string', description: 'Identity Store group ID' },
    requestId: { type: 'string', description: 'Assignment creation/deletion request ID' },
    filterAccountId: {
      type: 'string',
      description: 'Only list assignments for this AWS account ID (list_account_assignments)',
    },
    maxResults: {
      type: 'number',
      description: 'Maximum number of results to return (1-100; List Accounts allows at most 20)',
    },
    nextToken: { type: 'string', description: 'Pagination token from previous request' },
    membershipId: { type: 'string', description: 'Identity Store group membership ID' },
    userName: { type: 'string', description: 'User name for a new Identity Store user' },
    userDisplayName: { type: 'string', description: 'Display name for a new user' },
    givenName: { type: 'string', description: 'Given (first) name for a new user' },
    familyName: { type: 'string', description: 'Family (last) name for a new user' },
    title: { type: 'string', description: 'Job title for a new user' },
  },
  outputs: {
    message: { type: 'string', description: 'Operation status message' },
    instances: {
      type: 'json',
      description:
        'List of Identity Center instances (instanceArn, identityStoreId, name, status, statusReason, ownerAccountId, createdDate)',
    },
    accounts: {
      type: 'json',
      description: 'List of AWS accounts (id, arn, name, email, status, joinedTimestamp)',
    },
    permissionSets: {
      type: 'json',
      description:
        'List of permission sets (permissionSetArn, name, description, sessionDuration, createdDate)',
    },
    groups: {
      type: 'json',
      description: 'List of Identity Store groups (groupId, displayName, description, externalIds)',
    },
    memberships: {
      type: 'json',
      description: 'List of group memberships (membershipId, groupId, userId)',
    },
    users: {
      type: 'json',
      description:
        'List of Identity Store users (userId, userName, displayName, email, givenName, familyName, userStatus, title, externalIds)',
    },
    membershipId: {
      type: 'string',
      description: 'ID of the group membership created by Add User to Group',
    },
    identityStoreId: { type: 'string', description: 'Identity Store ID' },
    userId: { type: 'string', description: 'Identity Store user ID (use as principalId)' },
    userName: { type: 'string', description: 'Username in the Identity Store' },
    displayName: { type: 'string', description: 'Display name of the user or group' },
    email: { type: 'string', description: 'Email address of the user' },
    userStatus: { type: 'string', description: 'User account status (ENABLED or DISABLED)' },
    title: { type: 'string', description: 'Job title of the user' },
    givenName: { type: 'string', description: 'Given (first) name of the user' },
    familyName: { type: 'string', description: 'Family (last) name of the user' },
    externalIds: {
      type: 'json',
      description: 'External identity provider IDs on the user or group (issuer, id)',
    },
    groupId: { type: 'string', description: 'Identity Store group ID (use as principalId)' },
    description: { type: 'string', description: 'Group description' },
    id: { type: 'string', description: 'AWS account ID (from describe_account)' },
    arn: { type: 'string', description: 'AWS account ARN' },
    name: { type: 'string', description: 'AWS account name' },
    status: {
      type: 'string',
      description:
        'Assignment provisioning status (IN_PROGRESS, FAILED, SUCCEEDED) or account status',
    },
    requestId: { type: 'string', description: 'Request ID for polling assignment status' },
    accountId: { type: 'string', description: 'Target AWS account ID' },
    permissionSetArn: { type: 'string', description: 'Permission set ARN' },
    principalType: { type: 'string', description: 'Principal type (USER or GROUP)' },
    principalId: { type: 'string', description: 'Principal ID' },
    failureReason: { type: 'string', description: 'Failure reason if status is FAILED' },
    createdDate: { type: 'string', description: 'Date the request was created' },
    joinedTimestamp: { type: 'string', description: 'Date the account joined the organization' },
    assignments: {
      type: 'json',
      description:
        'List of account assignments (accountId, permissionSetArn, principalType, principalId)',
    },
    nextToken: { type: 'string', description: 'Pagination token for the next page' },
    count: { type: 'number', description: 'Number of items returned' },
  },
}

export const IdentityCenterBlockMeta = {
  tags: ['cloud', 'identity'],
  url: 'https://aws.amazon.com/iam/identity-center',
  templates: [
    {
      icon: IdentityCenterIcon,
      title: 'Identity Center access-review',
      prompt:
        'Build a scheduled quarterly workflow that surfaces AWS Identity Center permission sets and group memberships, requests owner attestation in Slack, and writes the audit log to a compliance table.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['legal', 'enterprise'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: IdentityCenterIcon,
      title: 'Identity Center new-hire onboarder',
      prompt:
        'Create a workflow that on a Workday new-hire event provisions AWS Identity Center permission sets based on role, and writes the assignment to a tracking table.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'automation'],
      alsoIntegrations: ['workday'],
    },
    {
      icon: IdentityCenterIcon,
      title: 'Identity Center offboarder',
      prompt:
        'Build a workflow that on a Workday termination revokes the user’s AWS Identity Center assignments and writes the action log to the security audit table.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'enterprise'],
      alsoIntegrations: ['workday'],
    },
    {
      icon: IdentityCenterIcon,
      title: 'Identity Center assignment monitor',
      prompt:
        'Create a scheduled workflow that snapshots AWS Identity Center account assignments and permission sets, flags new or broadened access, and pings the security Slack channel on changes.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'monitoring'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: IdentityCenterIcon,
      title: 'Identity Center permission-set drift',
      prompt:
        'Build a scheduled workflow that diffs AWS Identity Center permission sets against the Terraform source of truth, alerts on drift, and writes the report.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['devops', 'monitoring'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: IdentityCenterIcon,
      title: 'Identity Center orphaned-access finder',
      prompt:
        'Create a scheduled workflow that lists AWS Identity Center account assignments, flags principals with stale or unexpected access, emails owners for confirmation, and writes the findings to a security dashboard table.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['legal', 'enterprise'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: IdentityCenterIcon,
      title: 'Identity Center compliance reporter',
      prompt:
        'Build a scheduled workflow that produces an AWS Identity Center compliance report — permission sets, group memberships, and account assignments — and writes the file for auditors.',
      modules: ['scheduled', 'agent', 'files', 'workflows'],
      category: 'operations',
      tags: ['legal', 'enterprise'],
    },
  ],
  skills: [
    {
      name: 'grant-temporary-access',
      description:
        'Assign a permission set to a user or group on an AWS account through Identity Center and confirm the assignment completes. Use for just-in-time elevated access.',
      content:
        '# Grant Temporary Access\n\nProvision elevated access via an Identity Center account assignment.\n\n## Steps\n1. Resolve the Identity Center instance, target account, and permission set.\n2. Resolve the principal — get the user or group to confirm the correct ID and type.\n3. Create the account assignment for that principal, permission set, and account.\n4. Poll check assignment status until it reports SUCCEEDED.\n\n## Output\nConfirm the principal, account, permission set, and final assignment status. If it failed, surface the failure reason.',
    },
    {
      name: 'revoke-access',
      description:
        'Remove a permission set assignment from a user or group in Identity Center and confirm deletion. Use to wind down temporary or expired access.',
      content:
        '# Revoke Access\n\nRemove an account assignment to revoke access.\n\n## Steps\n1. List account assignments for principal to confirm the principal currently holds the permission set on the account.\n2. Delete the account assignment for that principal, permission set, and account.\n3. Poll check assignment deletion status until it reports SUCCEEDED.\n4. Re-list assignments to verify the grant is gone.\n\n## Output\nConfirm what was revoked and the final deletion status. Note if the assignment did not exist.',
    },
    {
      name: 'offboard-identity-center-user',
      description:
        'Remove a departing user from every Identity Center group and account assignment, then delete the user. Use for offboarding when Identity Center is the user directory.',
      content:
        '# Offboard Identity Center User\n\nRemove a user and all of their AWS access.\n\n## Steps\n1. Get the user by email to find the user ID.\n2. List group memberships for the user, and remove the user from each group by its membership ID.\n3. List account assignments for the user as principal, delete each, and poll check assignment deletion status until it reports SUCCEEDED.\n4. Delete the user.\n\n## Output\nReport the groups and assignments removed and confirm the user was deleted. Note that a session already open can keep working until it ends. If users are synced from an external identity provider, remove the user there too, or the next sync may not match.',
    },
    {
      name: 'access-audit-report',
      description:
        'Enumerate permission sets, account assignments, and group memberships in Identity Center to produce an access report. Use for compliance and periodic reviews.',
      content:
        '# Access Audit Report\n\nReport who has access to what across accounts.\n\n## Steps\n1. List instances and accounts to scope the report, and note the instance ARN and Identity Store ID.\n2. List permission sets for the instance.\n3. For every account and permission set pair, list assignments for account to collect the assigned principals.\n4. Resolve each principal by ID — describe user for USER principals, describe group for GROUP principals — and expand groups with list group memberships.\n5. Compile assignments grouped by account and permission set.\n\n## Output\nAn access report: per account, which principals hold which permission sets, with anything unexpected flagged for review.',
    },
  ],
} as const satisfies BlockMeta

export const IdentityCenterV2Block: BlockConfig = {
  ...IdentityCenterBlock,
  type: 'identity_center_v2',
  authMode: AuthMode.OAuth,
  hideFromToolbar: false,
  sunset: undefined,
  ...withSavedCredential(IdentityCenterBlock, {
    id: 'credential',
    type: 'oauth-input',
    serviceId: 'aws',
    title: 'AWS Credential',
  }),
}
