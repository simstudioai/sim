import { JumpCloudIcon } from '@/components/icons'
import type { BlockConfig, SubBlockConfig } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { mapperOperation } from '@/blocks/utils'

const USER_ID_OPERATIONS = [
  'jumpcloud_get_user',
  'jumpcloud_update_user',
  'jumpcloud_suspend_user',
  'jumpcloud_activate_user',
  'jumpcloud_unlock_user',
  'jumpcloud_reset_user_mfa',
  'jumpcloud_expire_user_password',
  'jumpcloud_list_user_memberships',
  'jumpcloud_list_user_devices',
  'jumpcloud_add_user_to_group',
  'jumpcloud_remove_user_from_group',
]

const GROUP_ID_OPERATIONS = [
  'jumpcloud_list_group_members',
  'jumpcloud_add_user_to_group',
  'jumpcloud_remove_user_from_group',
]

const DEVICE_ID_OPERATIONS = ['jumpcloud_get_device', 'jumpcloud_list_device_users']

const PROFILE_OPERATIONS = ['jumpcloud_create_user', 'jumpcloud_update_user']

const SEARCH_OPERATIONS = ['jumpcloud_search_users', 'jumpcloud_search_devices']

const PAGED_OPERATIONS = [
  'jumpcloud_search_users',
  'jumpcloud_search_devices',
  'jumpcloud_list_user_groups',
  'jumpcloud_list_group_members',
  'jumpcloud_list_user_memberships',
  'jumpcloud_list_user_devices',
  'jumpcloud_list_device_users',
]

const EVENTS_OPERATION = 'jumpcloud_query_events'

/** Optional profile text fields shared by Create User and Update User. */
const PROFILE_FIELDS = (
  [
    { id: 'firstname', title: 'First Name', placeholder: 'Jane' },
    { id: 'lastname', title: 'Last Name', placeholder: 'Doe' },
    { id: 'department', title: 'Department', placeholder: 'Engineering' },
    { id: 'jobTitle', title: 'Job Title', placeholder: 'Software Engineer' },
    {
      id: 'manager',
      title: 'Manager ID',
      placeholder: "Manager's JumpCloud user ID",
      mode: 'advanced',
    },
    { id: 'displayname', title: 'Display Name', placeholder: 'Jane Doe', mode: 'advanced' },
    {
      id: 'employeeIdentifier',
      title: 'Employee ID',
      placeholder: 'Unique employee ID',
      mode: 'advanced',
    },
    { id: 'company', title: 'Company', placeholder: 'Acme Inc.', mode: 'advanced' },
    { id: 'location', title: 'Location', placeholder: 'San Francisco', mode: 'advanced' },
    {
      id: 'alternateEmail',
      title: 'Alternate Email',
      placeholder: 'jane.personal@example.com',
      mode: 'advanced',
    },
  ] satisfies Pick<SubBlockConfig, 'id' | 'title' | 'placeholder' | 'mode'>[]
).map(
  (field): SubBlockConfig => ({
    ...field,
    type: 'short-input',
    condition: { field: 'operation', value: PROFILE_OPERATIONS },
  })
)

function emptyToUndefined(value: unknown): unknown {
  return value === '' || value === null ? undefined : value
}

/** A typed number, or undefined when blank; a non-number reaches the tool, which names the field. */
function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return Number(value)
}

export const JumpCloudBlock: BlockConfig = {
  type: 'jumpcloud',
  name: 'JumpCloud',
  description: 'Manage JumpCloud users, groups, and devices',
  longDescription:
    'Onboard and offboard people in JumpCloud: find, create, update, activate, and suspend users, unlock accounts, reset MFA, expire passwords, manage user group membership, look up devices and who can sign in to them, and query Directory Insights events.',
  docsLink: 'https://docs.sim.ai/integrations/jumpcloud',
  category: 'tools',
  integrationType: IntegrationType.Security,
  bgColor: '#FFFFFF',
  icon: JumpCloudIcon,
  authMode: AuthMode.OAuth,
  preview: true,
  canvasPresentation: {
    defaultTitle: 'JumpCloud',
    sentences: {
      byOperation: {
        jumpcloud_search_users: ['Search users', { text: 'for', field: 'searchTerm' }],
        jumpcloud_get_user: [{ text: 'Read user', field: 'userId', core: true }],
        jumpcloud_create_user: [
          { text: 'Create user', field: 'username', core: true },
          { text: 'with email', field: 'email' },
        ],
        jumpcloud_update_user: [{ text: 'Update user', field: 'userId', core: true }],
        jumpcloud_suspend_user: [{ text: 'Suspend user', field: 'userId', core: true }],
        jumpcloud_activate_user: [{ text: 'Activate user', field: 'userId', core: true }],
        jumpcloud_unlock_user: [{ text: 'Unlock user', field: 'userId', core: true }],
        jumpcloud_reset_user_mfa: [{ text: 'Reset MFA for', field: 'userId', core: true }],
        jumpcloud_expire_user_password: [
          { text: 'Expire password of', field: 'userId', core: true },
        ],
        jumpcloud_list_user_groups: ['List user groups'],
        jumpcloud_list_group_members: [
          { text: 'List members of group', field: 'groupId', core: true },
        ],
        jumpcloud_list_user_memberships: [
          { text: 'List groups of user', field: 'userId', core: true },
        ],
        jumpcloud_add_user_to_group: [
          { text: 'Add user', field: 'userId', core: true },
          { text: 'to group', field: 'groupId', core: true },
        ],
        jumpcloud_remove_user_from_group: [
          { text: 'Remove user', field: 'userId', core: true },
          { text: 'from group', field: 'groupId', core: true },
        ],
        jumpcloud_search_devices: ['Search devices', { text: 'for', field: 'searchTerm' }],
        jumpcloud_get_device: [{ text: 'Read device', field: 'deviceId', core: true }],
        jumpcloud_list_user_devices: [
          { text: 'List devices of user', field: 'userId', core: true },
        ],
        jumpcloud_list_device_users: [
          { text: 'List users of device', field: 'deviceId', core: true },
        ],
        jumpcloud_query_events: [
          { text: 'Query', field: 'services', core: true },
          { text: 'events since', field: 'startTime', core: true },
        ],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Search Users', id: 'jumpcloud_search_users' },
        { label: 'Get User', id: 'jumpcloud_get_user' },
        { label: 'Create User', id: 'jumpcloud_create_user' },
        { label: 'Update User', id: 'jumpcloud_update_user' },
        { label: 'Suspend User', id: 'jumpcloud_suspend_user' },
        { label: 'Activate User', id: 'jumpcloud_activate_user' },
        { label: 'Unlock User', id: 'jumpcloud_unlock_user' },
        { label: 'Reset User MFA', id: 'jumpcloud_reset_user_mfa' },
        { label: 'Expire User Password', id: 'jumpcloud_expire_user_password' },
        { label: 'List User Groups', id: 'jumpcloud_list_user_groups' },
        { label: 'List Group Members', id: 'jumpcloud_list_group_members' },
        { label: 'List User Memberships', id: 'jumpcloud_list_user_memberships' },
        { label: 'Add User to Group', id: 'jumpcloud_add_user_to_group' },
        { label: 'Remove User from Group', id: 'jumpcloud_remove_user_from_group' },
        { label: 'Search Devices', id: 'jumpcloud_search_devices' },
        { label: 'Get Device', id: 'jumpcloud_get_device' },
        { label: 'List User Devices', id: 'jumpcloud_list_user_devices' },
        { label: 'List Device Users', id: 'jumpcloud_list_device_users' },
        { label: 'Query Events', id: 'jumpcloud_query_events' },
      ],
      value: () => 'jumpcloud_search_users',
    },
    {
      id: 'credential',
      title: 'JumpCloud Account',
      type: 'oauth-input',
      serviceId: 'jumpcloud',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select JumpCloud credential',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'JumpCloud Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'searchTerm',
      title: 'Search Term',
      type: 'short-input',
      placeholder: 'Part of an email, username, or hostname',
      condition: { field: 'operation', value: SEARCH_OPERATIONS },
    },
    {
      id: 'searchFields',
      title: 'Search Fields',
      type: 'short-input',
      placeholder: 'Defaults to email,username or hostname,displayName',
      mode: 'advanced',
      condition: { field: 'operation', value: SEARCH_OPERATIONS },
    },
    {
      id: 'filter',
      title: 'Exact-Match Filter',
      type: 'code',
      language: 'json',
      placeholder: '{"department": "IT"}',
      mode: 'advanced',
      condition: { field: 'operation', value: SEARCH_OPERATIONS },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JumpCloud v1 search filter as JSON. Use field/value pairs for exact matches, such as {"department":"IT"}, and wrap several in {"and":[...]} or {"or":[...]}. Return ONLY the JSON.',
        generationType: 'json-object',
      },
    },
    {
      id: 'groupFilter',
      title: 'Filter',
      type: 'short-input',
      placeholder: 'name:eq:Engineering',
      condition: { field: 'operation', value: 'jumpcloud_list_user_groups' },
    },
    {
      id: 'userId',
      title: 'User ID',
      type: 'short-input',
      placeholder: 'JumpCloud user ID',
      condition: { field: 'operation', value: USER_ID_OPERATIONS },
      required: { field: 'operation', value: USER_ID_OPERATIONS },
    },
    {
      id: 'groupId',
      title: 'Group ID',
      type: 'short-input',
      placeholder: 'JumpCloud user group ID',
      condition: { field: 'operation', value: GROUP_ID_OPERATIONS },
      required: { field: 'operation', value: GROUP_ID_OPERATIONS },
    },
    {
      id: 'deviceId',
      title: 'Device ID',
      type: 'short-input',
      placeholder: 'JumpCloud device (system) ID',
      condition: { field: 'operation', value: DEVICE_ID_OPERATIONS },
      required: { field: 'operation', value: DEVICE_ID_OPERATIONS },
    },
    {
      id: 'username',
      title: 'Username',
      type: 'short-input',
      placeholder: 'jdoe',
      condition: { field: 'operation', value: PROFILE_OPERATIONS },
      required: { field: 'operation', value: 'jumpcloud_create_user' },
    },
    {
      id: 'email',
      title: 'Email',
      type: 'short-input',
      placeholder: 'jane.doe@example.com',
      condition: { field: 'operation', value: PROFILE_OPERATIONS },
      required: { field: 'operation', value: 'jumpcloud_create_user' },
    },
    ...PROFILE_FIELDS,
    {
      id: 'createState',
      title: 'State',
      type: 'dropdown',
      options: [
        { label: 'Organization default', id: '' },
        { label: 'Staged', id: 'STAGED' },
        { label: 'Activated', id: 'ACTIVATED' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'jumpcloud_create_user' },
    },
    {
      id: 'updateState',
      title: 'State',
      type: 'dropdown',
      options: [
        { label: 'No change', id: '' },
        { label: 'Activated', id: 'ACTIVATED' },
        { label: 'Suspended', id: 'SUSPENDED' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'jumpcloud_update_user' },
    },
    {
      id: 'sendEmail',
      title: 'Activation Email',
      type: 'dropdown',
      options: [
        { label: 'Send', id: '' },
        { label: "Don't send", id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'jumpcloud_activate_user' },
    },
    {
      id: 'emailAddress',
      title: 'Send Email To',
      type: 'short-input',
      placeholder: "Defaults to the user's address",
      mode: 'advanced',
      condition: { field: 'operation', value: 'jumpcloud_activate_user' },
    },
    {
      id: 'exclusionDays',
      title: 'MFA Grace Period (Days)',
      type: 'short-input',
      placeholder: '7',
      condition: { field: 'operation', value: 'jumpcloud_reset_user_mfa' },
    },
    {
      id: 'exclusionUntil',
      title: 'MFA Grace Period Ends',
      type: 'short-input',
      placeholder: '2026-01-31T00:00:00Z',
      mode: 'advanced',
      condition: { field: 'operation', value: 'jumpcloud_reset_user_mfa' },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate an ISO 8601 date-time in UTC for the end of an MFA grace period, such as 2026-01-31T00:00:00Z. Return ONLY the timestamp.',
        generationType: 'timestamp',
      },
    },
    {
      id: 'services',
      title: 'Services',
      type: 'short-input',
      placeholder: 'all, or directory,sso,systems',
      condition: { field: 'operation', value: EVENTS_OPERATION },
      required: { field: 'operation', value: EVENTS_OPERATION },
    },
    {
      id: 'startTime',
      title: 'Start Time',
      type: 'short-input',
      placeholder: '2026-01-01T00:00:00Z',
      condition: { field: 'operation', value: EVENTS_OPERATION },
      required: { field: 'operation', value: EVENTS_OPERATION },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate an RFC 3339 timestamp in UTC, such as 2026-01-01T00:00:00Z. Return ONLY the timestamp.',
        generationType: 'timestamp',
      },
    },
    {
      id: 'endTime',
      title: 'End Time',
      type: 'short-input',
      placeholder: 'Defaults to now',
      mode: 'advanced',
      condition: { field: 'operation', value: EVENTS_OPERATION },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate an RFC 3339 timestamp in UTC, such as 2026-01-31T00:00:00Z. Return ONLY the timestamp.',
        generationType: 'timestamp',
      },
    },
    {
      id: 'eventFilter',
      title: 'Event Filter',
      type: 'code',
      language: 'json',
      placeholder: '{"and": [{"username": "jdoe"}]}',
      mode: 'advanced',
      condition: { field: 'operation', value: EVENTS_OPERATION },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JumpCloud Directory Insights search_term as JSON: one of "and", "or", or "not" holding a list of field/value objects, such as {"and":[{"username":"jdoe"},{"client_ip":"1.2.3.4"}]}. Return ONLY the JSON.',
        generationType: 'json-object',
      },
    },
    {
      id: 'sort',
      title: 'Order',
      type: 'dropdown',
      options: [
        { label: 'Oldest first', id: '' },
        { label: 'Newest first', id: 'DESC' },
      ],
      value: () => '',
      mode: 'advanced',
      condition: { field: 'operation', value: EVENTS_OPERATION },
    },
    {
      id: 'eventLimit',
      title: 'Events per Page',
      type: 'short-input',
      placeholder: '1 to 1000, defaults to 100',
      mode: 'advanced',
      condition: { field: 'operation', value: EVENTS_OPERATION },
    },
    {
      id: 'searchAfter',
      title: 'Search After',
      type: 'short-input',
      placeholder: 'searchAfter from the previous page',
      mode: 'advanced',
      condition: { field: 'operation', value: EVENTS_OPERATION },
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      placeholder: '1 to 100, defaults to 10',
      mode: 'advanced',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
    },
    {
      id: 'skip',
      title: 'Skip',
      type: 'short-input',
      placeholder: '0',
      mode: 'advanced',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
    },
  ],
  tools: {
    access: [
      'jumpcloud_search_users',
      'jumpcloud_get_user',
      'jumpcloud_create_user',
      'jumpcloud_update_user',
      'jumpcloud_suspend_user',
      'jumpcloud_activate_user',
      'jumpcloud_unlock_user',
      'jumpcloud_reset_user_mfa',
      'jumpcloud_expire_user_password',
      'jumpcloud_list_user_groups',
      'jumpcloud_list_group_members',
      'jumpcloud_list_user_memberships',
      'jumpcloud_add_user_to_group',
      'jumpcloud_remove_user_from_group',
      'jumpcloud_search_devices',
      'jumpcloud_get_device',
      'jumpcloud_list_user_devices',
      'jumpcloud_list_device_users',
      'jumpcloud_query_events',
    ],
    config: {
      tool: (params) => params.operation,
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const fromAgent = Boolean(context?.operation)
        const isEvents = operation === EVENTS_OPERATION
        const dedicatedState =
          operation === 'jumpcloud_create_user'
            ? params.createState
            : operation === 'jumpcloud_update_user'
              ? params.updateState
              : undefined
        return {
          state: emptyToUndefined(dedicatedState) ?? (fromAgent ? params.state : undefined),
          filter:
            operation === 'jumpcloud_list_user_groups'
              ? (emptyToUndefined(params.groupFilter) ?? (fromAgent ? params.filter : undefined))
              : SEARCH_OPERATIONS.includes(operation)
                ? emptyToUndefined(params.filter)
                : undefined,
          searchTerm: isEvents
            ? (emptyToUndefined(params.eventFilter) ?? (fromAgent ? params.searchTerm : undefined))
            : SEARCH_OPERATIONS.includes(operation)
              ? emptyToUndefined(params.searchTerm)
              : undefined,
          limit: isEvents
            ? (optionalNumber(params.eventLimit) ??
              (fromAgent ? optionalNumber(params.limit) : undefined))
            : optionalNumber(params.limit),
          skip: optionalNumber(params.skip),
          exclusionDays: optionalNumber(params.exclusionDays),
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Saved JumpCloud API key credential' },
    userId: { type: 'string', description: 'JumpCloud user ID' },
    groupId: { type: 'string', description: 'JumpCloud user group ID' },
    deviceId: { type: 'string', description: 'JumpCloud device (system) ID' },
    searchTerm: { type: 'string', description: 'Partial text to search users or devices for' },
    searchFields: { type: 'string', description: 'Comma-separated fields to search' },
    filter: { type: 'string', description: 'Exact-match search filter as JSON' },
    groupFilter: { type: 'string', description: 'User group filter as field:operator:value' },
    username: { type: 'string', description: 'Username' },
    email: { type: 'string', description: 'Primary email address' },
    firstname: { type: 'string', description: 'First name' },
    lastname: { type: 'string', description: 'Last name' },
    displayname: { type: 'string', description: 'Display name' },
    department: { type: 'string', description: 'Department' },
    jobTitle: { type: 'string', description: 'Job title' },
    employeeIdentifier: { type: 'string', description: 'Employee ID' },
    company: { type: 'string', description: 'Company' },
    location: { type: 'string', description: 'Location' },
    manager: { type: 'string', description: "Manager's JumpCloud user ID" },
    alternateEmail: { type: 'string', description: 'Alternate email address' },
    createState: { type: 'string', description: 'State for a new user: STAGED or ACTIVATED' },
    updateState: { type: 'string', description: 'New state: ACTIVATED or SUSPENDED' },
    sendEmail: { type: 'string', description: 'false to activate without sending an email' },
    emailAddress: { type: 'string', description: 'Address for the activation email' },
    exclusionDays: { type: 'number', description: 'MFA grace period in days' },
    exclusionUntil: { type: 'string', description: 'End of the MFA grace period' },
    services: { type: 'string', description: 'Comma-separated Directory Insights services' },
    startTime: { type: 'string', description: 'Start of the event range' },
    endTime: { type: 'string', description: 'End of the event range' },
    eventFilter: { type: 'string', description: 'Directory Insights search_term as JSON' },
    sort: { type: 'string', description: 'Event order: ASC or DESC' },
    eventLimit: { type: 'number', description: 'Events per page' },
    searchAfter: { type: 'string', description: 'Cursor from the previous page of events' },
    limit: { type: 'number', description: 'Results per page' },
    skip: { type: 'number', description: 'Results to skip' },
  },
  outputs: {
    users: {
      type: 'json',
      description:
        'Users (id, username, email, firstname, lastname, displayname, state, activated, suspended, accountLocked, passwordExpired, passwordExpirationDate, mfaStatus, totpEnabled, department, jobTitle, employeeIdentifier, company, location, manager, created)',
    },
    user: { type: 'json', description: 'User, with the same fields as each entry in users' },
    totalCount: { type: 'number', description: 'Total results matching a search' },
    userId: { type: 'string', description: 'User an action was applied to' },
    groupId: { type: 'string', description: 'User group a membership change applied to' },
    success: { type: 'boolean', description: 'Whether JumpCloud accepted the action' },
    groups: {
      type: 'json',
      description: 'User groups (id, name, description, email, membershipMethod)',
    },
    items: {
      type: 'json',
      description:
        'Related objects (id, type, paths); each path lists the id and type of every hop, and a single hop is a direct link',
    },
    count: { type: 'number', description: 'Results on this page' },
    devices: {
      type: 'json',
      description:
        'Devices (id, displayName, hostname, serialNumber, os, osFamily, version, arch, active, lastContact, agentVersion, primaryUserId, fdeActive, fdeKeyPresent, mdmVendor, created)',
    },
    device: { type: 'json', description: 'Device, with the same fields as each entry in devices' },
    events: {
      type: 'json',
      description: 'Directory Insights events; fields vary by event type, and each has a timestamp',
    },
    hasMore: { type: 'boolean', description: 'Whether another page of events may follow' },
    searchAfter: {
      type: 'json',
      description: 'Cursor to pass as Search After to read the next page of events',
    },
  },
}
