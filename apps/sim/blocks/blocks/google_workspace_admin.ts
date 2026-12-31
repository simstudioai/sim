import { GoogleWorkspaceAdminIcon } from '@/components/icons'
import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { BlockConfig } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  mapperOperation,
  parseOptionalBooleanInput,
  parseOptionalNumberInput,
  SERVICE_ACCOUNT_SUBBLOCKS,
} from '@/blocks/utils'

const USER_KEY_OPERATIONS = [
  'google_workspace_admin_get_user',
  'google_workspace_admin_update_user',
  'google_workspace_admin_delete_user',
  'google_workspace_admin_undelete_user',
  'google_workspace_admin_suspend_user',
  'google_workspace_admin_unsuspend_user',
  'google_workspace_admin_reset_password',
  'google_workspace_admin_sign_out_user',
  'google_workspace_admin_list_user_tokens',
  'google_workspace_admin_revoke_user_token',
  'google_workspace_admin_turn_off_2sv',
  'google_workspace_admin_invalidate_backup_codes',
  'google_workspace_admin_list_user_aliases',
  'google_workspace_admin_add_user_alias',
  'google_workspace_admin_remove_user_alias',
]

const ALIAS_OPERATIONS = [
  'google_workspace_admin_add_user_alias',
  'google_workspace_admin_remove_user_alias',
]

const ACTIVITY_OPERATION = 'google_workspace_admin_list_activities'

const DEVICE_OPERATIONS = [
  'google_workspace_admin_list_mobile_devices',
  'google_workspace_admin_list_chromeos_devices',
]

/** Applications the Reports API documents for `activities.list`. */
const ACTIVITY_APPLICATIONS = [
  { label: 'Login', id: 'login' },
  { label: 'Admin console', id: 'admin' },
  { label: 'User accounts', id: 'user_accounts' },
  { label: 'Token', id: 'token' },
  { label: 'SAML', id: 'saml' },
  { label: 'Drive', id: 'drive' },
  { label: 'Gmail', id: 'gmail' },
  { label: 'Calendar', id: 'calendar' },
  { label: 'Groups', id: 'groups' },
  { label: 'Groups Enterprise', id: 'groups_enterprise' },
  { label: 'Device audit', id: 'mobile' },
  { label: 'Chrome', id: 'chrome' },
  { label: 'Chrome Sync', id: 'chrome_sync' },
  { label: 'Context-Aware Access', id: 'context_aware_access' },
  { label: 'Access evaluation', id: 'access_evaluation' },
  { label: 'Access Transparency', id: 'access_transparency' },
  { label: 'Admin data action', id: 'admin_data_action' },
  { label: 'Rules', id: 'rules' },
  { label: 'Vault', id: 'vault' },
  { label: 'Takeout', id: 'takeout' },
  { label: 'Data migration', id: 'data_migration' },
  { label: 'Directory Sync', id: 'directory_sync' },
  { label: 'LDAP', id: 'ldap' },
  { label: 'Profile', id: 'profile' },
  { label: 'Contacts', id: 'contacts' },
  { label: 'Chat', id: 'chat' },
  { label: 'Meet', id: 'meet' },
  { label: 'Meet hardware', id: 'meet_hardware' },
  { label: 'Voice', id: 'voice' },
  { label: 'Keep', id: 'keep' },
  { label: 'Tasks', id: 'tasks' },
  { label: 'Jamboard', id: 'jamboard' },
  { label: 'Data Studio', id: 'data_studio' },
  { label: 'Classroom', id: 'classroom' },
  { label: 'Assignments', id: 'assignments' },
  { label: 'Graduation', id: 'graduation' },
  { label: 'Cloud Search', id: 'cloud_search' },
  { label: 'Google Cloud', id: 'gcp' },
  { label: 'Google+', id: 'gplus' },
  { label: 'Gemini in Workspace apps', id: 'gemini_in_workspace_apps' },
  { label: 'Gemini Notebook', id: 'gemini_notebook' },
  { label: 'Workspace Studio', id: 'workspace_studio' },
]

/**
 * The shared impersonation field, worded for this block: Admin SDK calls made through a
 * domain-wide-delegation service account succeed only when it acts as an admin.
 */
const ADMIN_IMPERSONATION_SUBBLOCKS = SERVICE_ACCOUNT_SUBBLOCKS.map((subBlock) => ({
  ...subBlock,
  title: 'Admin Email',
  placeholder: 'Admin to act as (required for service accounts)',
}))

const CREATE_OR_UPDATE_USER = [
  'google_workspace_admin_create_user',
  'google_workspace_admin_update_user',
]

const PASSWORD_OPERATIONS = [
  'google_workspace_admin_create_user',
  'google_workspace_admin_reset_password',
]

const CREATE_OR_UPDATE_ORG_UNIT = [
  'google_workspace_admin_create_org_unit',
  'google_workspace_admin_update_org_unit',
]

const ORG_UNIT_KEY_OPERATIONS = [
  'google_workspace_admin_get_org_unit',
  'google_workspace_admin_update_org_unit',
  'google_workspace_admin_delete_org_unit',
]

const ORG_UNIT_CUSTOMER_OPERATIONS = [
  'google_workspace_admin_list_org_units',
  'google_workspace_admin_create_org_unit',
  ...ORG_UNIT_KEY_OPERATIONS,
]

const LICENSE_USER_OPERATIONS = [
  'google_workspace_admin_assign_license',
  'google_workspace_admin_get_license',
  'google_workspace_admin_remove_license',
]

const LICENSE_OPERATIONS = [...LICENSE_USER_OPERATIONS, 'google_workspace_admin_list_licenses']

const LIST_OPERATIONS = [
  'google_workspace_admin_list_users',
  'google_workspace_admin_list_licenses',
  'google_workspace_admin_list_transfer_applications',
  'google_workspace_admin_list_data_transfers',
  ACTIVITY_OPERATION,
  ...DEVICE_OPERATIONS,
]

const USER_OUTPUT_OPERATIONS = [
  'google_workspace_admin_get_user',
  'google_workspace_admin_create_user',
  'google_workspace_admin_update_user',
  'google_workspace_admin_suspend_user',
  'google_workspace_admin_unsuspend_user',
  'google_workspace_admin_reset_password',
]

const MESSAGE_OUTPUT_OPERATIONS = [
  'google_workspace_admin_delete_user',
  'google_workspace_admin_undelete_user',
  'google_workspace_admin_sign_out_user',
  'google_workspace_admin_revoke_user_token',
  'google_workspace_admin_turn_off_2sv',
  'google_workspace_admin_invalidate_backup_codes',
  'google_workspace_admin_remove_user_alias',
  'google_workspace_admin_delete_org_unit',
  'google_workspace_admin_remove_license',
]

/**
 * Google Workspace admin operations: user lifecycle, sign-in security, org units, licenses, data
 * transfer, audit logs, and device lists. Super-admin grants, role assignments, and device
 * actions such as wipes are left out on purpose.
 * Optional choices start empty so nothing is sent until someone picks a value.
 */
export const GoogleWorkspaceAdminBlock: BlockConfig = {
  type: 'google_workspace_admin',
  name: 'Google Workspace Admin',
  description:
    'Manage Google Workspace users, sign-in security, licenses, data transfers, devices, and audit logs',
  authMode: AuthMode.OAuth,
  longDescription:
    "Create, update, suspend, delete, and restore Google Workspace users, reset passwords, sign users out, revoke app access, turn off 2-Step Verification, invalidate backup codes, manage email aliases and org units, assign and remove licenses, transfer a user's data to someone else, list managed mobile and ChromeOS devices, and read audit logs. Connects with a Google admin account or a service account with domain-wide delegation; each operation asks only for the scope it needs.",
  docsLink: 'https://docs.sim.ai/integrations/google_workspace_admin',
  category: 'tools',
  integrationType: IntegrationType.Security,
  bgColor: '#E8F0FE',
  icon: GoogleWorkspaceAdminIcon,
  preview: true,
  canvasPresentation: {
    defaultTitle: 'Google Workspace Admin',
    sentences: {
      byOperation: {
        google_workspace_admin_list_users: ['List users', { text: 'matching', field: 'query' }],
        google_workspace_admin_get_user: [{ text: 'Read user', field: 'userKey', core: true }],
        google_workspace_admin_create_user: [
          { text: 'Create user', field: 'primaryEmail', core: true },
          { text: 'in', field: 'orgUnitPath' },
        ],
        google_workspace_admin_update_user: [{ text: 'Update user', field: 'userKey', core: true }],
        google_workspace_admin_delete_user: [{ text: 'Delete user', field: 'userKey', core: true }],
        google_workspace_admin_undelete_user: [
          { text: 'Restore user', field: 'userKey', core: true },
        ],
        google_workspace_admin_suspend_user: [
          { text: 'Suspend user', field: 'userKey', core: true },
        ],
        google_workspace_admin_unsuspend_user: [
          { text: 'Unsuspend user', field: 'userKey', core: true },
        ],
        google_workspace_admin_reset_password: [
          { text: 'Reset password of', field: 'userKey', core: true },
        ],
        google_workspace_admin_sign_out_user: [{ text: 'Sign out', field: 'userKey', core: true }],
        google_workspace_admin_list_user_tokens: [
          { text: 'List app access of', field: 'userKey', core: true },
        ],
        google_workspace_admin_revoke_user_token: [
          { text: 'Revoke app', field: 'clientId', core: true },
          { text: 'for', field: 'userKey', core: true },
        ],
        google_workspace_admin_turn_off_2sv: [
          { text: 'Turn off 2-Step Verification for', field: 'userKey', core: true },
        ],
        google_workspace_admin_invalidate_backup_codes: [
          { text: 'Invalidate backup codes of', field: 'userKey', core: true },
        ],
        google_workspace_admin_list_user_aliases: [
          { text: 'List aliases of', field: 'userKey', core: true },
        ],
        google_workspace_admin_add_user_alias: [
          { text: 'Add alias', field: 'alias', core: true },
          { text: 'to', field: 'userKey', core: true },
        ],
        google_workspace_admin_remove_user_alias: [
          { text: 'Remove alias', field: 'alias', core: true },
          { text: 'from', field: 'userKey', core: true },
        ],
        google_workspace_admin_list_org_units: [
          'List org units',
          { text: 'under', field: 'orgUnitPath' },
        ],
        google_workspace_admin_get_org_unit: [
          { text: 'Read org unit', field: 'orgUnitPath', core: true },
        ],
        google_workspace_admin_create_org_unit: [
          { text: 'Create org unit', field: 'name', core: true },
          { text: 'under', field: 'parentOrgUnitPath', core: true },
        ],
        google_workspace_admin_update_org_unit: [
          { text: 'Update org unit', field: 'orgUnitPath', core: true },
        ],
        google_workspace_admin_delete_org_unit: [
          { text: 'Delete org unit', field: 'orgUnitPath', core: true },
        ],
        google_workspace_admin_assign_license: [
          { text: 'Assign SKU', field: 'skuId', core: true },
          { text: 'to', field: 'userId', core: true },
        ],
        google_workspace_admin_get_license: [
          { text: 'Read SKU', field: 'skuId', core: true },
          { text: 'license of', field: 'userId', core: true },
        ],
        google_workspace_admin_remove_license: [
          { text: 'Remove SKU', field: 'skuId', core: true },
          { text: 'from', field: 'userId', core: true },
        ],
        google_workspace_admin_list_licenses: [
          { text: 'List licenses for', field: 'productId', core: true },
          { text: ', SKU', field: 'skuId' },
        ],
        google_workspace_admin_list_transfer_applications: ['List transferable applications'],
        google_workspace_admin_create_data_transfer: [
          { text: 'Transfer data from', field: 'oldOwnerUserId', core: true },
          { text: 'to', field: 'newOwnerUserId', core: true },
        ],
        google_workspace_admin_get_data_transfer: [
          { text: 'Read data transfer', field: 'dataTransferId', core: true },
        ],
        google_workspace_admin_list_data_transfers: [
          'List data transfers',
          { text: 'from', field: 'oldOwnerUserId' },
        ],
        google_workspace_admin_list_activities: [
          { text: 'List', field: 'applicationName', core: true },
          'audit activity',
          { text: 'of', field: 'activityUserKey' },
        ],
        google_workspace_admin_list_mobile_devices: [
          'List mobile devices',
          { text: 'matching', field: 'deviceQuery' },
        ],
        google_workspace_admin_list_chromeos_devices: [
          'List ChromeOS devices',
          { text: 'matching', field: 'deviceQuery' },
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
        { label: 'List Users', id: 'google_workspace_admin_list_users' },
        { label: 'Get User', id: 'google_workspace_admin_get_user' },
        { label: 'Create User', id: 'google_workspace_admin_create_user' },
        { label: 'Update User', id: 'google_workspace_admin_update_user' },
        { label: 'Suspend User', id: 'google_workspace_admin_suspend_user' },
        { label: 'Unsuspend User', id: 'google_workspace_admin_unsuspend_user' },
        { label: 'Delete User', id: 'google_workspace_admin_delete_user' },
        { label: 'Undelete User', id: 'google_workspace_admin_undelete_user' },
        { label: 'Reset Password', id: 'google_workspace_admin_reset_password' },
        { label: 'Sign Out User', id: 'google_workspace_admin_sign_out_user' },
        { label: 'List App Access', id: 'google_workspace_admin_list_user_tokens' },
        { label: 'Revoke App Access', id: 'google_workspace_admin_revoke_user_token' },
        { label: 'Turn Off 2-Step Verification', id: 'google_workspace_admin_turn_off_2sv' },
        {
          label: 'Invalidate Backup Codes',
          id: 'google_workspace_admin_invalidate_backup_codes',
        },
        { label: 'List User Aliases', id: 'google_workspace_admin_list_user_aliases' },
        { label: 'Add User Alias', id: 'google_workspace_admin_add_user_alias' },
        { label: 'Remove User Alias', id: 'google_workspace_admin_remove_user_alias' },
        { label: 'List Org Units', id: 'google_workspace_admin_list_org_units' },
        { label: 'Get Org Unit', id: 'google_workspace_admin_get_org_unit' },
        { label: 'Create Org Unit', id: 'google_workspace_admin_create_org_unit' },
        { label: 'Update Org Unit', id: 'google_workspace_admin_update_org_unit' },
        { label: 'Delete Org Unit', id: 'google_workspace_admin_delete_org_unit' },
        { label: 'Assign License', id: 'google_workspace_admin_assign_license' },
        { label: 'Get License', id: 'google_workspace_admin_get_license' },
        { label: 'Remove License', id: 'google_workspace_admin_remove_license' },
        { label: 'List Licenses', id: 'google_workspace_admin_list_licenses' },
        {
          label: 'List Transfer Applications',
          id: 'google_workspace_admin_list_transfer_applications',
        },
        { label: 'Transfer Data', id: 'google_workspace_admin_create_data_transfer' },
        { label: 'Get Data Transfer', id: 'google_workspace_admin_get_data_transfer' },
        { label: 'List Data Transfers', id: 'google_workspace_admin_list_data_transfers' },
        { label: 'List Audit Activities', id: ACTIVITY_OPERATION },
        { label: 'List Mobile Devices', id: 'google_workspace_admin_list_mobile_devices' },
        { label: 'List ChromeOS Devices', id: 'google_workspace_admin_list_chromeos_devices' },
      ],
      value: () => 'google_workspace_admin_list_users',
    },
    {
      id: 'credential',
      title: 'Google Workspace Admin Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      required: true,
      serviceId: 'google-workspace-admin',
      requiredScopes: getDefaultToolScopesForProvider('google-workspace-admin'),
      placeholder: 'Select Google Workspace admin account',
    },
    {
      id: 'manualCredential',
      title: 'Google Workspace Admin Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    ...ADMIN_IMPERSONATION_SUBBLOCKS,

    {
      id: 'userKey',
      title: 'User',
      type: 'short-input',
      placeholder: 'jane@example.com or user ID (Undelete takes the user ID only)',
      condition: { field: 'operation', value: USER_KEY_OPERATIONS },
      required: { field: 'operation', value: USER_KEY_OPERATIONS },
    },
    {
      id: 'alias',
      title: 'Alias Email',
      type: 'short-input',
      placeholder: 'jane.doe@example.com',
      condition: { field: 'operation', value: ALIAS_OPERATIONS },
      required: { field: 'operation', value: ALIAS_OPERATIONS },
    },
    {
      id: 'primaryEmail',
      title: 'Primary Email',
      type: 'short-input',
      placeholder: 'jane@example.com',
      condition: { field: 'operation', value: CREATE_OR_UPDATE_USER },
      required: { field: 'operation', value: 'google_workspace_admin_create_user' },
    },
    {
      id: 'givenName',
      title: 'First Name',
      type: 'short-input',
      placeholder: 'Jane',
      condition: { field: 'operation', value: CREATE_OR_UPDATE_USER },
      required: { field: 'operation', value: 'google_workspace_admin_create_user' },
    },
    {
      id: 'familyName',
      title: 'Last Name',
      type: 'short-input',
      placeholder: 'Doe',
      condition: { field: 'operation', value: CREATE_OR_UPDATE_USER },
      required: { field: 'operation', value: 'google_workspace_admin_create_user' },
    },
    {
      id: 'password',
      title: 'Password',
      type: 'short-input',
      password: true,
      placeholder: 'Enter a password of 8 to 100 characters',
      condition: {
        field: 'operation',
        value: PASSWORD_OPERATIONS,
      },
      required: {
        field: 'operation',
        value: PASSWORD_OPERATIONS,
      },
    },
    {
      id: 'changePasswordAtNextLogin',
      title: 'Require Password Change at Next Sign-In',
      type: 'switch',
      condition: {
        field: 'operation',
        value: PASSWORD_OPERATIONS,
      },
    },
    {
      id: 'orgUnitPath',
      title: 'Org Unit Path',
      type: 'short-input',
      placeholder: '/Sales/West',
      condition: {
        field: 'operation',
        value: [
          ...CREATE_OR_UPDATE_USER,
          'google_workspace_admin_undelete_user',
          'google_workspace_admin_list_org_units',
          ...ORG_UNIT_KEY_OPERATIONS,
        ],
      },
      required: { field: 'operation', value: ORG_UNIT_KEY_OPERATIONS },
    },
    {
      id: 'managerEmail',
      title: 'Manager Email',
      type: 'short-input',
      placeholder: 'manager@example.com',
      condition: { field: 'operation', value: CREATE_OR_UPDATE_USER },
    },
    {
      id: 'department',
      title: 'Department',
      type: 'short-input',
      placeholder: 'Engineering',
      condition: { field: 'operation', value: CREATE_OR_UPDATE_USER },
    },
    {
      id: 'jobTitle',
      title: 'Job Title',
      type: 'short-input',
      placeholder: 'Software Engineer',
      condition: { field: 'operation', value: CREATE_OR_UPDATE_USER },
    },
    {
      id: 'recoveryEmail',
      title: 'Recovery Email',
      type: 'short-input',
      placeholder: 'jane.personal@example.org',
      mode: 'advanced',
      condition: { field: 'operation', value: CREATE_OR_UPDATE_USER },
    },
    {
      id: 'recoveryPhone',
      title: 'Recovery Phone',
      type: 'short-input',
      placeholder: '+16505551212',
      mode: 'advanced',
      condition: { field: 'operation', value: CREATE_OR_UPDATE_USER },
    },
    {
      id: 'customSchemas',
      title: 'Custom Fields',
      type: 'code',
      language: 'json',
      placeholder: '{"Employment": {"EmployeeType": "Contractor"}}',
      mode: 'advanced',
      condition: { field: 'operation', value: CREATE_OR_UPDATE_USER },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a Google Workspace customSchemas JSON object keyed by custom schema name, each holding field name to value pairs, from the description. Return ONLY the JSON object.',
        placeholder: 'Describe the custom fields to set...',
        generationType: 'json-object',
      },
    },
    {
      id: 'clientId',
      title: 'App Client ID',
      type: 'short-input',
      placeholder: 'Client ID from List App Access',
      condition: { field: 'operation', value: 'google_workspace_admin_revoke_user_token' },
      required: { field: 'operation', value: 'google_workspace_admin_revoke_user_token' },
    },
    {
      id: 'name',
      title: 'Org Unit Name',
      type: 'short-input',
      placeholder: 'West',
      condition: {
        field: 'operation',
        value: CREATE_OR_UPDATE_ORG_UNIT,
      },
      required: { field: 'operation', value: 'google_workspace_admin_create_org_unit' },
    },
    {
      id: 'parentOrgUnitPath',
      title: 'Parent Org Unit Path',
      type: 'short-input',
      placeholder: '/ for the top level, or /Sales',
      condition: {
        field: 'operation',
        value: CREATE_OR_UPDATE_ORG_UNIT,
      },
      required: { field: 'operation', value: 'google_workspace_admin_create_org_unit' },
    },
    {
      id: 'description',
      title: 'Description',
      type: 'short-input',
      placeholder: 'Enter a description of the org unit',
      condition: {
        field: 'operation',
        value: CREATE_OR_UPDATE_ORG_UNIT,
      },
    },
    {
      id: 'type',
      title: 'Depth',
      type: 'dropdown',
      options: [
        { label: 'Direct children (default)', id: '' },
        { label: 'All levels', id: 'all' },
        { label: 'All levels, including the parent', id: 'allIncludingParent' },
      ],
      value: () => '',
      mode: 'advanced',
      condition: { field: 'operation', value: 'google_workspace_admin_list_org_units' },
    },
    {
      id: 'productId',
      title: 'Product ID',
      type: 'short-input',
      placeholder: 'Google-Apps',
      condition: {
        field: 'operation',
        value: LICENSE_OPERATIONS,
      },
      required: {
        field: 'operation',
        value: LICENSE_OPERATIONS,
      },
    },
    {
      id: 'skuId',
      title: 'SKU ID',
      type: 'short-input',
      placeholder: '1010020027',
      condition: {
        field: 'operation',
        value: LICENSE_OPERATIONS,
      },
      required: { field: 'operation', value: LICENSE_USER_OPERATIONS },
    },
    {
      id: 'userId',
      title: 'User Email',
      type: 'short-input',
      placeholder: 'jane@example.com',
      condition: { field: 'operation', value: LICENSE_USER_OPERATIONS },
      required: { field: 'operation', value: LICENSE_USER_OPERATIONS },
    },
    {
      id: 'licenseCustomerId',
      title: 'Customer ID',
      type: 'short-input',
      placeholder: 'C01234567',
      condition: { field: 'operation', value: 'google_workspace_admin_list_licenses' },
      required: { field: 'operation', value: 'google_workspace_admin_list_licenses' },
    },
    {
      id: 'oldOwnerUserId',
      title: 'From User ID',
      type: 'short-input',
      placeholder: 'User ID of the current owner, from Get User',
      condition: {
        field: 'operation',
        value: [
          'google_workspace_admin_create_data_transfer',
          'google_workspace_admin_list_data_transfers',
        ],
      },
      required: { field: 'operation', value: 'google_workspace_admin_create_data_transfer' },
    },
    {
      id: 'newOwnerUserId',
      title: 'To User ID',
      type: 'short-input',
      placeholder: 'User ID of the new owner, from Get User',
      condition: {
        field: 'operation',
        value: [
          'google_workspace_admin_create_data_transfer',
          'google_workspace_admin_list_data_transfers',
        ],
      },
      required: { field: 'operation', value: 'google_workspace_admin_create_data_transfer' },
    },
    {
      id: 'applicationId',
      title: 'Application ID',
      type: 'short-input',
      placeholder: '55656082996 for Drive and Docs',
      condition: { field: 'operation', value: 'google_workspace_admin_create_data_transfer' },
      required: { field: 'operation', value: 'google_workspace_admin_create_data_transfer' },
    },
    {
      id: 'applicationTransferParams',
      title: 'Transfer Parameters',
      type: 'code',
      language: 'json',
      placeholder: '[{"key": "PRIVACY_LEVEL", "value": ["PRIVATE", "SHARED"]}]',
      condition: { field: 'operation', value: 'google_workspace_admin_create_data_transfer' },
    },
    {
      id: 'dataTransferId',
      title: 'Data Transfer ID',
      type: 'short-input',
      placeholder: 'ID returned by Transfer Data',
      condition: { field: 'operation', value: 'google_workspace_admin_get_data_transfer' },
      required: { field: 'operation', value: 'google_workspace_admin_get_data_transfer' },
    },
    {
      id: 'status',
      title: 'Status',
      type: 'short-input',
      placeholder: 'Only transfers with this status',
      mode: 'advanced',
      condition: { field: 'operation', value: 'google_workspace_admin_list_data_transfers' },
    },
    {
      id: 'applicationName',
      title: 'Application',
      type: 'dropdown',
      options: [{ label: 'Select an application', id: '' }, ...ACTIVITY_APPLICATIONS],
      value: () => '',
      condition: { field: 'operation', value: ACTIVITY_OPERATION },
      required: { field: 'operation', value: ACTIVITY_OPERATION },
    },
    {
      id: 'activityUserKey',
      title: 'Actor',
      type: 'short-input',
      placeholder: 'Who performed the activity, or blank for every user',
      tooltip:
        'The user who acted. To find admin events about a user, such as their suspension, leave this blank and use Event Filters.',
      mode: 'advanced',
      condition: { field: 'operation', value: ACTIVITY_OPERATION },
    },
    {
      id: 'startTime',
      title: 'Start Time',
      type: 'short-input',
      placeholder: '2026-08-01T00:00:00.000Z',
      tooltip: 'Gmail needs both a start and an end time, at most 30 days apart.',
      mode: 'advanced',
      condition: { field: 'operation', value: ACTIVITY_OPERATION },
      wandConfig: {
        enabled: true,
        placeholder: 'Describe the start of the time range',
        prompt:
          'Generate an RFC 3339 UTC timestamp for the start of an audit log time range, for example 2026-08-01T00:00:00.000Z. Return ONLY the timestamp - no explanations, no extra text.',
        generationType: 'timestamp',
      },
    },
    {
      id: 'endTime',
      title: 'End Time',
      type: 'short-input',
      placeholder: 'Defaults to now',
      mode: 'advanced',
      condition: { field: 'operation', value: ACTIVITY_OPERATION },
      wandConfig: {
        enabled: true,
        placeholder: 'Describe the end of the time range',
        prompt:
          'Generate an RFC 3339 UTC timestamp for the end of an audit log time range, for example 2026-08-15T00:00:00.000Z. Return ONLY the timestamp - no explanations, no extra text.',
        generationType: 'timestamp',
      },
    },
    {
      id: 'eventName',
      title: 'Event Name',
      type: 'short-input',
      placeholder: 'login_failure',
      mode: 'advanced',
      condition: { field: 'operation', value: ACTIVITY_OPERATION },
    },
    {
      id: 'filters',
      title: 'Event Filters',
      type: 'short-input',
      placeholder: 'doc_id==12345, or USER_EMAIL==jane@example.com for admin events',
      mode: 'advanced',
      condition: { field: 'operation', value: ACTIVITY_OPERATION },
    },
    {
      id: 'actorIpAddress',
      title: 'Actor IP Address',
      type: 'short-input',
      placeholder: 'Only activity from this IP address',
      mode: 'advanced',
      condition: { field: 'operation', value: ACTIVITY_OPERATION },
    },
    {
      id: 'deviceQuery',
      title: 'Search Query',
      type: 'short-input',
      placeholder: 'email:jane@example.com, or recent_user:jane@example.com for ChromeOS',
      tooltip:
        'For mobile devices, email: matches by prefix, so email:joe@example.com also matches joe.sabia@example.com. Check the email list on each device.',
      mode: 'advanced',
      condition: { field: 'operation', value: DEVICE_OPERATIONS },
    },
    {
      id: 'domain',
      title: 'Domain',
      type: 'short-input',
      placeholder: 'Defaults to every domain in the account',
      mode: 'advanced',
      condition: { field: 'operation', value: 'google_workspace_admin_list_users' },
    },
    {
      id: 'query',
      title: 'Search Query',
      type: 'short-input',
      placeholder: 'orgUnitPath=/Sales or email:jane*',
      mode: 'advanced',
      condition: { field: 'operation', value: 'google_workspace_admin_list_users' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a Google Workspace Directory API user search query from the description.
Clauses are field operator value, separated by spaces, for example:
- email:jane* (prefix match on email)
- givenName:Jane familyName:Doe
- orgUnitPath=/Sales
- isSuspended=true
- isAdmin=false
- manager=boss@example.com
Return ONLY the query string.`,
        placeholder: 'Describe the users to find...',
      },
    },
    {
      id: 'showDeleted',
      title: 'Show Deleted Users',
      type: 'switch',
      mode: 'advanced',
      condition: { field: 'operation', value: 'google_workspace_admin_list_users' },
    },
    {
      id: 'orderBy',
      title: 'Order By',
      type: 'dropdown',
      options: [
        { label: 'Default order', id: '' },
        { label: 'Email', id: 'email' },
        { label: 'First name', id: 'givenName' },
        { label: 'Last name', id: 'familyName' },
      ],
      value: () => '',
      mode: 'advanced',
      condition: { field: 'operation', value: 'google_workspace_admin_list_users' },
    },
    {
      id: 'sortOrder',
      title: 'Sort Order',
      type: 'dropdown',
      options: [
        { label: 'Default order', id: '' },
        { label: 'Ascending', id: 'ASCENDING' },
        { label: 'Descending', id: 'DESCENDING' },
      ],
      value: () => '',
      mode: 'advanced',
      condition: { field: 'operation', value: 'google_workspace_admin_list_users' },
    },
    {
      id: 'projection',
      title: 'Fields',
      type: 'dropdown',
      options: [
        { label: 'Basic (default)', id: '' },
        { label: 'Full, with custom fields', id: 'full' },
        { label: 'Basic plus chosen custom schemas', id: 'custom' },
      ],
      value: () => '',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['google_workspace_admin_list_users', 'google_workspace_admin_get_user'],
      },
    },
    {
      id: 'customFieldMask',
      title: 'Custom Schemas',
      type: 'short-input',
      placeholder: 'Employment,Badge',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['google_workspace_admin_list_users', 'google_workspace_admin_get_user'],
      },
    },
    {
      id: 'customerId',
      title: 'Customer ID',
      type: 'short-input',
      placeholder: 'Defaults to your own account',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'google_workspace_admin_list_users',
          ...ORG_UNIT_CUSTOMER_OPERATIONS,
          'google_workspace_admin_list_transfer_applications',
          'google_workspace_admin_list_data_transfers',
          ACTIVITY_OPERATION,
          ...DEVICE_OPERATIONS,
        ],
      },
    },
    {
      id: 'maxResults',
      title: 'Max Results',
      type: 'short-input',
      placeholder: "Defaults to Google's page size",
      mode: 'advanced',
      condition: { field: 'operation', value: LIST_OPERATIONS },
    },
    {
      id: 'pageToken',
      title: 'Page Token',
      type: 'short-input',
      placeholder: 'Next page token from a previous run',
      mode: 'advanced',
      condition: { field: 'operation', value: LIST_OPERATIONS },
    },
  ],
  tools: {
    access: [
      'google_workspace_admin_list_users',
      'google_workspace_admin_get_user',
      'google_workspace_admin_create_user',
      'google_workspace_admin_update_user',
      'google_workspace_admin_suspend_user',
      'google_workspace_admin_unsuspend_user',
      'google_workspace_admin_delete_user',
      'google_workspace_admin_undelete_user',
      'google_workspace_admin_reset_password',
      'google_workspace_admin_sign_out_user',
      'google_workspace_admin_list_user_tokens',
      'google_workspace_admin_revoke_user_token',
      'google_workspace_admin_turn_off_2sv',
      'google_workspace_admin_invalidate_backup_codes',
      'google_workspace_admin_list_user_aliases',
      'google_workspace_admin_add_user_alias',
      'google_workspace_admin_remove_user_alias',
      'google_workspace_admin_list_org_units',
      'google_workspace_admin_get_org_unit',
      'google_workspace_admin_create_org_unit',
      'google_workspace_admin_update_org_unit',
      'google_workspace_admin_delete_org_unit',
      'google_workspace_admin_assign_license',
      'google_workspace_admin_get_license',
      'google_workspace_admin_remove_license',
      'google_workspace_admin_list_licenses',
      'google_workspace_admin_list_transfer_applications',
      'google_workspace_admin_create_data_transfer',
      'google_workspace_admin_get_data_transfer',
      'google_workspace_admin_list_data_transfers',
      ACTIVITY_OPERATION,
      ...DEVICE_OPERATIONS,
    ],
    config: {
      tool: (params) => params.operation,
      params: (params, context) => {
        const { licenseCustomerId, activityUserKey, deviceQuery, ...rest } = params
        const operation = mapperOperation(params, context)
        return {
          ...rest,
          maxResults: parseOptionalNumberInput(params.maxResults, 'Max Results', {
            integer: true,
            min: 1,
          }),
          changePasswordAtNextLogin: parseOptionalBooleanInput(params.changePasswordAtNextLogin),
          showDeleted: parseOptionalBooleanInput(params.showDeleted),
          ...(operation === 'google_workspace_admin_list_licenses'
            ? { customerId: blockFieldOrToolArg(context, licenseCustomerId, params.customerId) }
            : {}),
          ...(operation === ACTIVITY_OPERATION
            ? { userKey: blockFieldOrToolArg(context, activityUserKey, params.userKey) }
            : {}),
          ...(operation && DEVICE_OPERATIONS.includes(operation)
            ? { query: blockFieldOrToolArg(context, deviceQuery, params.query) }
            : {}),
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Google Workspace admin credential' },
    impersonateUserEmail: {
      type: 'string',
      description: 'Admin email a service account acts as',
    },
    userKey: { type: 'string', description: 'Primary email, alias email, or user ID' },
    primaryEmail: { type: 'string', description: 'Primary email for a new or renamed user' },
    givenName: { type: 'string', description: 'First name' },
    familyName: { type: 'string', description: 'Last name' },
    password: { type: 'string', description: 'Password for a new user or a reset' },
    changePasswordAtNextLogin: {
      type: 'boolean',
      description: 'Require a password change at next sign-in',
    },
    orgUnitPath: { type: 'string', description: 'Org unit path' },
    managerEmail: { type: 'string', description: "Manager's email address" },
    department: { type: 'string', description: 'Department' },
    jobTitle: { type: 'string', description: 'Job title' },
    recoveryEmail: { type: 'string', description: 'Recovery email address' },
    recoveryPhone: { type: 'string', description: 'Recovery phone in E.164 format' },
    customSchemas: { type: 'json', description: 'Custom schema fields keyed by schema name' },
    clientId: { type: 'string', description: 'Client ID of the app to revoke' },
    name: { type: 'string', description: 'Org unit name' },
    parentOrgUnitPath: { type: 'string', description: 'Parent org unit path' },
    description: { type: 'string', description: 'Org unit description' },
    type: { type: 'string', description: 'Which org units to list: children or all' },
    productId: { type: 'string', description: 'License product ID' },
    skuId: { type: 'string', description: 'License SKU ID' },
    userId: { type: 'string', description: "Licensed user's primary email" },
    licenseCustomerId: {
      type: 'string',
      description: 'Customer ID of the account, for listing licenses',
    },
    alias: { type: 'string', description: 'Alias email address' },
    applicationName: { type: 'string', description: 'Application whose audit activity to list' },
    activityUserKey: {
      type: 'string',
      description: 'User who performed the audit activity, blank for every user',
    },
    startTime: { type: 'string', description: 'Start of the audit time range (RFC 3339)' },
    endTime: { type: 'string', description: 'End of the audit time range (RFC 3339)' },
    eventName: { type: 'string', description: 'Audit event name to match' },
    filters: { type: 'string', description: 'Audit event parameter filters' },
    actorIpAddress: { type: 'string', description: 'IP address the activity came from' },
    deviceQuery: { type: 'string', description: 'Device search query' },
    oldOwnerUserId: { type: 'string', description: 'User ID of the current data owner' },
    newOwnerUserId: { type: 'string', description: 'User ID of the new data owner' },
    applicationId: { type: 'string', description: 'Application ID to transfer data for' },
    applicationTransferParams: {
      type: 'json',
      description: 'Transfer parameters for the application',
    },
    dataTransferId: { type: 'string', description: 'Data transfer ID' },
    status: { type: 'string', description: 'Data transfer status filter' },
    domain: { type: 'string', description: 'Domain to list users from' },
    query: { type: 'string', description: 'User search query' },
    showDeleted: { type: 'boolean', description: 'List deleted users instead' },
    orderBy: { type: 'string', description: 'Sort field for users' },
    sortOrder: { type: 'string', description: 'Sort direction' },
    projection: { type: 'string', description: 'Which user fields to return' },
    customFieldMask: { type: 'string', description: 'Custom schemas to return' },
    customerId: { type: 'string', description: 'Customer ID of the account' },
    maxResults: { type: 'number', description: 'Results per page' },
    pageToken: { type: 'string', description: 'Token for the next page' },
  },
  outputs: {
    user: {
      type: 'json',
      description:
        'User, for Get, Create, Update, Suspend, Unsuspend, and Reset Password (id, primaryEmail, name, suspended, orgUnitPath, customerId, isEnrolledIn2Sv, relations, organizations, customSchemas, ...)',
      condition: { field: 'operation', value: USER_OUTPUT_OPERATIONS },
    },
    users: {
      type: 'json',
      description: 'Users, for List Users ([{id, primaryEmail, name, ...}])',
      condition: { field: 'operation', value: 'google_workspace_admin_list_users' },
    },
    message: {
      type: 'string',
      description: 'Confirmation, for operations Google answers with no body',
      condition: { field: 'operation', value: MESSAGE_OUTPUT_OPERATIONS },
    },
    tokens: {
      type: 'json',
      description: 'Apps with access, for List App Access ([{clientId, displayText, scopes}])',
      condition: { field: 'operation', value: 'google_workspace_admin_list_user_tokens' },
    },
    orgUnit: {
      type: 'json',
      description:
        'Org unit, for Get, Create, and Update Org Unit (orgUnitId, name, orgUnitPath, parentOrgUnitPath, description)',
      condition: {
        field: 'operation',
        value: [
          'google_workspace_admin_get_org_unit',
          'google_workspace_admin_create_org_unit',
          'google_workspace_admin_update_org_unit',
        ],
      },
    },
    orgUnits: {
      type: 'json',
      description: 'Org units, for List Org Units ([{orgUnitId, name, orgUnitPath, ...}])',
      condition: { field: 'operation', value: 'google_workspace_admin_list_org_units' },
    },
    license: {
      type: 'json',
      description:
        'License assignment, for Assign and Get License (userId, productId, productName, skuId, skuName)',
      condition: {
        field: 'operation',
        value: ['google_workspace_admin_assign_license', 'google_workspace_admin_get_license'],
      },
    },
    licenses: {
      type: 'json',
      description: 'License assignments, for List Licenses ([{userId, productId, skuId, ...}])',
      condition: { field: 'operation', value: 'google_workspace_admin_list_licenses' },
    },
    applications: {
      type: 'json',
      description:
        'Transferable applications, for List Transfer Applications ([{id, name, transferParams}])',
      condition: { field: 'operation', value: 'google_workspace_admin_list_transfer_applications' },
    },
    transfer: {
      type: 'json',
      description:
        'Data transfer, for Transfer Data and Get Data Transfer (id, oldOwnerUserId, newOwnerUserId, overallTransferStatusCode, requestTime, applicationDataTransfers)',
      condition: {
        field: 'operation',
        value: [
          'google_workspace_admin_create_data_transfer',
          'google_workspace_admin_get_data_transfer',
        ],
      },
    },
    transfers: {
      type: 'json',
      description:
        'Data transfers, for List Data Transfers ([{id, overallTransferStatusCode, ...}])',
      condition: { field: 'operation', value: 'google_workspace_admin_list_data_transfers' },
    },
    aliases: {
      type: 'json',
      description: 'Aliases, for List User Aliases ([{alias, primaryEmail, id}])',
      condition: { field: 'operation', value: 'google_workspace_admin_list_user_aliases' },
    },
    alias: {
      type: 'json',
      description: 'Added alias, for Add User Alias (alias, primaryEmail, id)',
      condition: { field: 'operation', value: 'google_workspace_admin_add_user_alias' },
    },
    activities: {
      type: 'json',
      description:
        'Audit records, for List Audit Activities ([{id: {time, applicationName}, actor: {email}, ipAddress, events: [{type, name, parameters}]}])',
      condition: { field: 'operation', value: ACTIVITY_OPERATION },
    },
    mobileDevices: {
      type: 'json',
      description:
        'Mobile devices, for List Mobile Devices ([{resourceId, email, model, os, type, status, lastSync, ...}])',
      condition: { field: 'operation', value: 'google_workspace_admin_list_mobile_devices' },
    },
    chromeOsDevices: {
      type: 'json',
      description:
        'ChromeOS devices, for List ChromeOS Devices ([{deviceId, serialNumber, model, status, recentUsers, ...}])',
      condition: { field: 'operation', value: 'google_workspace_admin_list_chromeos_devices' },
    },
    nextPageToken: {
      type: 'string',
      description: 'Token for the next page of a list, or null on the last page',
      condition: { field: 'operation', value: LIST_OPERATIONS },
    },
  },
}
