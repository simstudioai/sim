import { JumpCloudIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta, SubBlockConfig } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { blockFieldOrToolArg, mapperOperation, parseOptionalNumberInput } from '@/blocks/utils'

const USER_ID_OPERATIONS = [
  'jumpcloud_get_user',
  'jumpcloud_update_user',
  'jumpcloud_suspend_user',
  'jumpcloud_activate_user',
  'jumpcloud_resend_activation_email',
  'jumpcloud_unlock_user',
  'jumpcloud_reset_user_mfa',
  'jumpcloud_expire_user_password',
  'jumpcloud_list_user_memberships',
  'jumpcloud_list_user_devices',
  'jumpcloud_add_user_to_group',
  'jumpcloud_remove_user_from_group',
  'jumpcloud_delete_user',
  'jumpcloud_add_user_to_application',
  'jumpcloud_remove_user_from_application',
  'jumpcloud_remove_user_from_device',
]

const GROUP_ID_OPERATIONS = [
  'jumpcloud_list_group_members',
  'jumpcloud_add_user_to_group',
  'jumpcloud_remove_user_from_group',
  'jumpcloud_add_group_to_application',
  'jumpcloud_remove_group_from_application',
]

const APPLICATION_ID_OPERATIONS = [
  'jumpcloud_list_application_groups',
  'jumpcloud_add_group_to_application',
  'jumpcloud_remove_group_from_application',
  'jumpcloud_add_user_to_application',
  'jumpcloud_remove_user_from_application',
]

const DEVICE_ID_OPERATIONS = [
  'jumpcloud_get_device',
  'jumpcloud_list_device_users',
  'jumpcloud_lock_device',
  'jumpcloud_restart_device',
  'jumpcloud_shutdown_device',
  'jumpcloud_erase_device',
  'jumpcloud_remove_user_from_device',
  'jumpcloud_delete_device',
]

/** Device actions that take a PIN, which JumpCloud requires to lock or erase a Mac. */
const PIN_OPERATIONS = ['jumpcloud_lock_device', 'jumpcloud_erase_device']

const PROFILE_OPERATIONS = ['jumpcloud_create_user', 'jumpcloud_update_user']

const COMMAND_RESULTS_OPERATION = 'jumpcloud_search_command_results'

/** Searches whose exact-match filter is JSON; Search Command Results takes text instead. */
const JSON_FILTER_SEARCH_OPERATIONS = [
  'jumpcloud_search_users',
  'jumpcloud_search_devices',
  'jumpcloud_search_commands',
]

const SEARCH_OPERATIONS = [...JSON_FILTER_SEARCH_OPERATIONS, COMMAND_RESULTS_OPERATION]

const ACTIVATION_EMAIL_OPERATIONS = ['jumpcloud_activate_user', 'jumpcloud_resend_activation_email']

const PAGED_OPERATIONS = [
  ...SEARCH_OPERATIONS,
  'jumpcloud_list_user_groups',
  'jumpcloud_list_group_members',
  'jumpcloud_list_user_memberships',
  'jumpcloud_list_user_devices',
  'jumpcloud_list_device_users',
  'jumpcloud_list_applications',
  'jumpcloud_list_application_groups',
]

const EVENTS_OPERATION = 'jumpcloud_query_events'

/** Device commands that answer with the device ID and whether JumpCloud accepted them. */
const DEVICE_ACTION_OPERATIONS = [
  'jumpcloud_lock_device',
  'jumpcloud_restart_device',
  'jumpcloud_shutdown_device',
  'jumpcloud_erase_device',
]

/** User actions that answer with the user ID and whether JumpCloud accepted them. */
const USER_ACTION_OPERATIONS = [
  'jumpcloud_suspend_user',
  'jumpcloud_activate_user',
  'jumpcloud_resend_activation_email',
  'jumpcloud_unlock_user',
  'jumpcloud_reset_user_mfa',
  'jumpcloud_expire_user_password',
  'jumpcloud_add_user_to_group',
  'jumpcloud_remove_user_from_group',
  'jumpcloud_add_user_to_application',
  'jumpcloud_remove_user_from_application',
]

const APPLICATION_ACCESS_OPERATIONS = [
  'jumpcloud_add_group_to_application',
  'jumpcloud_remove_group_from_application',
  'jumpcloud_add_user_to_application',
  'jumpcloud_remove_user_from_application',
]

/** v2 graph traversals, which return related objects as `items`. */
const GRAPH_LIST_OPERATIONS = [
  'jumpcloud_list_group_members',
  'jumpcloud_list_user_memberships',
  'jumpcloud_list_user_devices',
  'jumpcloud_list_device_users',
  'jumpcloud_list_application_groups',
]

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

export const JumpCloudBlock: BlockConfig = {
  type: 'jumpcloud',
  name: 'JumpCloud',
  description: 'Manage JumpCloud users, groups, app access, and devices',
  longDescription:
    'Onboard and offboard people in JumpCloud: find, create, update, activate, suspend, and delete users, unlock accounts, reset MFA, expire passwords, manage user group membership and application access, resend activation emails, look up devices and who can sign in to them, lock, restart, shut down, or erase Windows, Linux, and Mac devices, unbind users from devices, delete device records, find and run saved commands and read their results, and query Directory Insights events.',
  docsLink: 'https://docs.sim.ai/integrations/jumpcloud',
  category: 'tools',
  integrationType: IntegrationType.Security,
  bgColor: '#FFFFFF',
  icon: JumpCloudIcon,
  authMode: AuthMode.OAuth,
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
        jumpcloud_resend_activation_email: [
          { text: 'Resend activation email to', field: 'userId', core: true },
        ],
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
        jumpcloud_list_applications: ['List applications'],
        jumpcloud_list_application_groups: [
          { text: 'List groups with access to application', field: 'applicationId', core: true },
        ],
        jumpcloud_add_group_to_application: [
          { text: 'Add group', field: 'groupId', core: true },
          { text: 'to application', field: 'applicationId', core: true },
        ],
        jumpcloud_remove_group_from_application: [
          { text: 'Remove group', field: 'groupId', core: true },
          { text: 'from application', field: 'applicationId', core: true },
        ],
        jumpcloud_add_user_to_application: [
          { text: 'Add user', field: 'userId', core: true },
          { text: 'to application', field: 'applicationId', core: true },
        ],
        jumpcloud_remove_user_from_application: [
          { text: 'Remove user', field: 'userId', core: true },
          { text: 'from application', field: 'applicationId', core: true },
        ],
        jumpcloud_lock_device: [{ text: 'Lock device', field: 'deviceId', core: true }],
        jumpcloud_restart_device: [{ text: 'Restart device', field: 'deviceId', core: true }],
        jumpcloud_shutdown_device: [{ text: 'Shut down device', field: 'deviceId', core: true }],
        jumpcloud_erase_device: [{ text: 'Erase device', field: 'deviceId', core: true }],
        jumpcloud_remove_user_from_device: [
          { text: 'Remove user', field: 'userId', core: true },
          { text: 'from device', field: 'deviceId', core: true },
        ],
        jumpcloud_delete_device: [{ text: 'Delete device', field: 'deviceId', core: true }],
        jumpcloud_search_commands: ['Search commands', { text: 'for', field: 'searchTerm' }],
        jumpcloud_search_command_results: [
          'Search command results',
          { text: 'for', field: 'searchTerm' },
        ],
        jumpcloud_get_command_result: [
          { text: 'Read command result', field: 'commandResultId', core: true },
        ],
        jumpcloud_run_command: [
          { text: 'Run command', field: 'commandId', core: true },
          { text: 'on devices', field: 'deviceIds', core: true },
        ],
        jumpcloud_delete_user: [{ text: 'Delete user', field: 'userId', core: true }],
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
        { label: 'Resend Activation Email', id: 'jumpcloud_resend_activation_email' },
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
        { label: 'Remove User from Device', id: 'jumpcloud_remove_user_from_device' },
        { label: 'List Applications', id: 'jumpcloud_list_applications' },
        { label: 'List Application Groups', id: 'jumpcloud_list_application_groups' },
        { label: 'Add Group to Application', id: 'jumpcloud_add_group_to_application' },
        { label: 'Remove Group from Application', id: 'jumpcloud_remove_group_from_application' },
        { label: 'Add User to Application', id: 'jumpcloud_add_user_to_application' },
        { label: 'Remove User from Application', id: 'jumpcloud_remove_user_from_application' },
        { label: 'Query Events', id: 'jumpcloud_query_events' },
        { label: 'Lock Device', id: 'jumpcloud_lock_device' },
        { label: 'Restart Device', id: 'jumpcloud_restart_device' },
        { label: 'Shut Down Device', id: 'jumpcloud_shutdown_device' },
        { label: 'Search Commands', id: 'jumpcloud_search_commands' },
        { label: 'Run Command', id: 'jumpcloud_run_command' },
        { label: 'Search Command Results', id: 'jumpcloud_search_command_results' },
        { label: 'Get Command Result', id: 'jumpcloud_get_command_result' },
        { label: 'Erase Device', id: 'jumpcloud_erase_device' },
        { label: 'Delete Device', id: 'jumpcloud_delete_device' },
        { label: 'Delete User', id: 'jumpcloud_delete_user' },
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
      placeholder: 'Part of an email, username, hostname, or command name',
      condition: { field: 'operation', value: SEARCH_OPERATIONS },
    },
    {
      id: 'searchFields',
      title: 'Search Fields',
      type: 'short-input',
      placeholder:
        'Defaults to email,username for users, hostname,displayName for devices, or name',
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
      condition: { field: 'operation', value: JSON_FILTER_SEARCH_OPERATIONS },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JumpCloud v1 search filter as JSON. Use field/value pairs for exact matches, such as {"department":"IT"}, and wrap several in {"and":[...]} or {"or":[...]}. Return ONLY the JSON.',
        generationType: 'json-object',
      },
    },
    {
      id: 'commandResultFilter',
      title: 'Filter',
      type: 'short-input',
      placeholder: 'workflowInstanceId:$eq:62f3c599ec4e928499069c7f',
      mode: 'advanced',
      condition: { field: 'operation', value: COMMAND_RESULTS_OPERATION },
    },
    {
      id: 'groupFilter',
      title: 'Filter',
      type: 'short-input',
      placeholder: 'name:eq:Engineering',
      mode: 'advanced',
      condition: { field: 'operation', value: 'jumpcloud_list_user_groups' },
    },
    {
      id: 'applicationFilter',
      title: 'Filter',
      type: 'short-input',
      placeholder: 'displayLabel:$eq:Slack',
      mode: 'advanced',
      condition: { field: 'operation', value: 'jumpcloud_list_applications' },
    },
    {
      id: 'applicationId',
      title: 'Application ID',
      type: 'short-input',
      placeholder: 'JumpCloud application ID',
      condition: { field: 'operation', value: APPLICATION_ID_OPERATIONS },
      required: { field: 'operation', value: APPLICATION_ID_OPERATIONS },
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
      id: 'pin',
      title: 'PIN',
      type: 'short-input',
      placeholder: 'Six-digit PIN (Macs only; required to lock or erase one)',
      password: true,
      condition: { field: 'operation', value: PIN_OPERATIONS },
    },
    {
      id: 'commandId',
      title: 'Command ID',
      type: 'short-input',
      placeholder: 'JumpCloud command ID, from Search Commands',
      condition: { field: 'operation', value: 'jumpcloud_run_command' },
      required: true,
    },
    {
      id: 'commandResultId',
      title: 'Command Result ID',
      type: 'short-input',
      placeholder: 'Command result ID, from Search Command Results',
      condition: { field: 'operation', value: 'jumpcloud_get_command_result' },
      required: true,
    },
    {
      id: 'deviceIds',
      title: 'Device IDs',
      type: 'short-input',
      placeholder: 'Comma-separated JumpCloud device IDs',
      condition: { field: 'operation', value: 'jumpcloud_run_command' },
      required: true,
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
        { label: 'Suspended', id: 'SUSPENDED' },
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
      condition: { field: 'operation', value: ACTIVATION_EMAIL_OPERATIONS },
    },
    {
      id: 'cascadeManager',
      title: 'Clear Manager on Reports',
      type: 'switch',
      condition: { field: 'operation', value: 'jumpcloud_delete_user' },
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
      'jumpcloud_resend_activation_email',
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
      'jumpcloud_remove_user_from_device',
      'jumpcloud_list_applications',
      'jumpcloud_list_application_groups',
      'jumpcloud_add_group_to_application',
      'jumpcloud_remove_group_from_application',
      'jumpcloud_add_user_to_application',
      'jumpcloud_remove_user_from_application',
      'jumpcloud_query_events',
      'jumpcloud_lock_device',
      'jumpcloud_restart_device',
      'jumpcloud_shutdown_device',
      'jumpcloud_search_commands',
      'jumpcloud_run_command',
      'jumpcloud_search_command_results',
      'jumpcloud_get_command_result',
      'jumpcloud_erase_device',
      'jumpcloud_delete_device',
      'jumpcloud_delete_user',
    ],
    config: {
      tool: (params) => params.operation,
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const isEvents = operation === EVENTS_OPERATION
        const dedicatedState =
          operation === 'jumpcloud_create_user'
            ? params.createState
            : operation === 'jumpcloud_update_user'
              ? params.updateState
              : undefined
        const dedicatedFilter =
          operation === 'jumpcloud_list_user_groups'
            ? params.groupFilter
            : operation === 'jumpcloud_list_applications'
              ? params.applicationFilter
              : operation === COMMAND_RESULTS_OPERATION
                ? params.commandResultFilter
                : undefined
        return {
          state: blockFieldOrToolArg(context, dedicatedState, params.state),
          filter: JSON_FILTER_SEARCH_OPERATIONS.includes(operation)
            ? params.filter || undefined
            : blockFieldOrToolArg(context, dedicatedFilter, params.filter),
          searchTerm: isEvents
            ? blockFieldOrToolArg(context, params.eventFilter, params.searchTerm)
            : SEARCH_OPERATIONS.includes(operation)
              ? params.searchTerm || undefined
              : undefined,
          limit: parseOptionalNumberInput(
            isEvents ? blockFieldOrToolArg(context, params.eventLimit, params.limit) : params.limit,
            'Limit'
          ),
          skip: parseOptionalNumberInput(params.skip, 'Skip'),
          exclusionDays: parseOptionalNumberInput(params.exclusionDays, 'Grace days'),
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
    applicationId: { type: 'string', description: 'JumpCloud application ID' },
    applicationFilter: {
      type: 'string',
      description: 'Application filter as field:$operator:value',
    },
    commandId: { type: 'string', description: 'JumpCloud command ID' },
    deviceIds: { type: 'string', description: 'Comma-separated devices to run the command on' },
    commandResultId: { type: 'string', description: 'JumpCloud command result ID' },
    cascadeManager: {
      type: 'boolean',
      description: "Clear the Manager field on the deleted user's reports",
    },
    searchTerm: {
      type: 'string',
      description: 'Partial text to search users, devices, commands, or command results for',
    },
    searchFields: { type: 'string', description: 'Comma-separated fields to search' },
    filter: {
      type: 'string',
      description: 'Exact-match filter as JSON for users, devices, or commands',
    },
    commandResultFilter: {
      type: 'string',
      description: 'Command result filter as field:$operator:value',
    },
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
    createState: {
      type: 'string',
      description: 'State for a new user: STAGED, ACTIVATED, or SUSPENDED',
    },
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
      condition: { field: 'operation', value: 'jumpcloud_search_users' },
    },
    user: {
      type: 'json',
      description: 'User, with the same fields as each entry in users',
      condition: {
        field: 'operation',
        value: [
          'jumpcloud_get_user',
          'jumpcloud_create_user',
          'jumpcloud_update_user',
          'jumpcloud_delete_user',
        ],
      },
    },
    totalCount: {
      type: 'number',
      description: 'Total results JumpCloud reports',
      condition: {
        field: 'operation',
        value: [...SEARCH_OPERATIONS, 'jumpcloud_list_applications'],
      },
    },
    userId: {
      type: 'string',
      description: 'User an action was applied to',
      condition: {
        field: 'operation',
        value: [...USER_ACTION_OPERATIONS, 'jumpcloud_remove_user_from_device'],
      },
    },
    groupId: {
      type: 'string',
      description: 'User group a change applied to',
      condition: {
        field: 'operation',
        value: [
          'jumpcloud_add_user_to_group',
          'jumpcloud_remove_user_from_group',
          'jumpcloud_add_group_to_application',
          'jumpcloud_remove_group_from_application',
        ],
      },
    },
    applications: {
      type: 'json',
      description:
        'Applications (id, name, displayName, displayLabel, description, active, ssoUrl, created)',
      condition: { field: 'operation', value: 'jumpcloud_list_applications' },
    },
    applicationId: {
      type: 'string',
      description: 'Application an access change applied to',
      condition: { field: 'operation', value: APPLICATION_ACCESS_OPERATIONS },
    },
    deviceId: {
      type: 'string',
      description: 'Device an action was sent to',
      condition: {
        field: 'operation',
        value: [...DEVICE_ACTION_OPERATIONS, 'jumpcloud_remove_user_from_device'],
      },
    },
    deviceIds: {
      type: 'json',
      description: 'Devices a command was sent to',
      condition: { field: 'operation', value: 'jumpcloud_run_command' },
    },
    queueIds: {
      type: 'json',
      description: 'IDs of the queued command runs',
      condition: { field: 'operation', value: 'jumpcloud_run_command' },
    },
    workflowInstanceId: {
      type: 'string',
      description: 'ID JumpCloud gave a command run',
      condition: { field: 'operation', value: 'jumpcloud_run_command' },
    },
    commands: {
      type: 'json',
      description:
        'Saved commands (id, name, description, commandType, launchType, trigger, schedule, scheduleRepeatType, managedBy, createdAt, updatedAt)',
      condition: { field: 'operation', value: 'jumpcloud_search_commands' },
    },
    results: {
      type: 'json',
      description:
        'Command results (id, name, deviceId, deviceName, user, sudo, exitCode, output, error, requestTime, responseTime, workflowId); output and error hold their first 40 characters',
      condition: { field: 'operation', value: COMMAND_RESULTS_OPERATION },
    },
    result: {
      type: 'json',
      description:
        'Command result, with the same fields as each entry in results and the full output',
      condition: { field: 'operation', value: 'jumpcloud_get_command_result' },
    },
    success: {
      type: 'boolean',
      description: 'Whether JumpCloud accepted the action',
      condition: {
        field: 'operation',
        value: [
          ...USER_ACTION_OPERATIONS,
          'jumpcloud_add_group_to_application',
          'jumpcloud_remove_group_from_application',
          ...DEVICE_ACTION_OPERATIONS,
          'jumpcloud_remove_user_from_device',
        ],
      },
    },
    groups: {
      type: 'json',
      description: 'User groups (id, name, description, email, membershipMethod)',
      condition: { field: 'operation', value: 'jumpcloud_list_user_groups' },
    },
    items: {
      type: 'json',
      description:
        'Related objects (id, type, paths); each path lists the id and type of every hop, and a single hop is a direct link',
      condition: { field: 'operation', value: GRAPH_LIST_OPERATIONS },
    },
    count: {
      type: 'number',
      description: 'Results on this page',
      condition: {
        field: 'operation',
        value: [...GRAPH_LIST_OPERATIONS, 'jumpcloud_list_user_groups', EVENTS_OPERATION],
      },
    },
    devices: {
      type: 'json',
      description:
        'Devices (id, displayName, hostname, serialNumber, os, osFamily, version, arch, active, lastContact, agentVersion, primaryUserId, fdeActive, fdeKeyPresent, mdmVendor, created)',
      condition: { field: 'operation', value: 'jumpcloud_search_devices' },
    },
    device: {
      type: 'json',
      description: 'Device, with the same fields as each entry in devices',
      condition: { field: 'operation', value: ['jumpcloud_get_device', 'jumpcloud_delete_device'] },
    },
    events: {
      type: 'json',
      description: 'Directory Insights events; fields vary by event type, and each has a timestamp',
      condition: { field: 'operation', value: EVENTS_OPERATION },
    },
    hasMore: {
      type: 'boolean',
      description: 'Whether another page of events may follow',
      condition: { field: 'operation', value: EVENTS_OPERATION },
    },
    searchAfter: {
      type: 'json',
      description: 'Cursor to pass as Search After to read the next page of events',
      condition: { field: 'operation', value: EVENTS_OPERATION },
    },
  },
}

export const JumpCloudBlockMeta = {
  tags: ['identity', 'automation'],
  url: 'https://jumpcloud.com',
  templates: [
    {
      icon: JumpCloudIcon,
      title: 'JumpCloud new-hire provisioning',
      prompt:
        'Build a workflow triggered when an employee is created in BambooHR that creates the matching JumpCloud user, adds them to the user groups for their department, and emails IT a summary.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'enterprise'],
      alsoIntegrations: ['bamboohr', 'gmail'],
    },
    {
      icon: JumpCloudIcon,
      title: 'JumpCloud offboarding',
      prompt:
        'Create a workflow that takes a departing employee email, suspends their JumpCloud user, removes them from their groups and devices, and posts the actions taken to the IT Slack channel.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'enterprise'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: JumpCloudIcon,
      title: 'JumpCloud group access review',
      prompt:
        'Build a scheduled quarterly workflow that lists JumpCloud user groups and their members, flags groups bound to sensitive applications, and writes the review to a compliance table.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['legal', 'enterprise'],
    },
    {
      icon: JumpCloudIcon,
      title: 'JumpCloud locked account helper',
      prompt:
        'Create an agent that takes a locked-out employee from a Slack request, finds their JumpCloud user, unlocks the account, and replies with the next steps.',
      modules: ['agent', 'workflows'],
      category: 'support',
      tags: ['support', 'automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: JumpCloudIcon,
      title: 'JumpCloud failed sign-in digest',
      prompt:
        'Build a scheduled daily workflow that queries JumpCloud events for failed sign-ins, groups them by user and source address, and posts the suspicious ones to the security Slack channel.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'monitoring'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: JumpCloudIcon,
      title: 'JumpCloud application access request',
      prompt:
        'Create a workflow that takes an access request for an application, waits for a manager to approve it, adds the user to the application in JumpCloud, and records the grant in an access table.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'automation'],
    },
    {
      icon: JumpCloudIcon,
      title: 'JumpCloud device inventory sync',
      prompt:
        'Build a scheduled workflow that searches JumpCloud devices, reads the users of each device, and keeps a device inventory table up to date.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'sync'],
    },
  ],
  skills: [
    {
      name: 'offboard-jumpcloud-user',
      description: 'Suspend a JumpCloud user and remove their group and device access.',
      content:
        '# Offboard User\n\nRevoke access for a departing user in JumpCloud.\n\n## Steps\n1. Run Search Users to find the user and confirm them with Get User.\n2. Run Suspend User to block sign-in.\n3. Run List User Memberships and Remove User from Group for each group.\n4. Run List User Devices and Remove User from Device for each device.\n5. Only run Delete User when permanent removal is explicitly requested.\n\n## Output\nConfirm the user status, the groups and devices removed, and whether the user was deleted.',
    },
    {
      name: 'unlock-and-reset-mfa',
      description: 'Help a locked-out JumpCloud user by unlocking them and resetting MFA.',
      content:
        '# Unlock and Reset MFA\n\nRestore sign-in for a locked-out user.\n\n## Steps\n1. Run Search Users to find the user.\n2. Run Unlock User when the account is locked.\n3. Run Reset User MFA when they lost their authenticator.\n4. Run Expire User Password when their password must be changed at next sign-in.\n\n## Output\nConfirm each action taken on the user.',
    },
    {
      name: 'review-sign-in-events',
      description: 'Query JumpCloud events for one user to review recent sign-in activity.',
      content:
        '# Review Sign-In Events\n\nReview recent JumpCloud activity for one user.\n\n## Steps\n1. Run Search Users to confirm the username.\n2. Run Query Events for the time window, filtered to that user.\n3. Group the events by type, result, and source address, and call out failures.\n\n## Output\nA short timeline of events with any that need follow-up.',
    },
  ],
} as const satisfies BlockMeta
