import { GoogleWorkspaceAdminIcon } from '@/components/icons'
import { getScopesForService } from '@/lib/oauth/utils'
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
  'google_workspace_admin_list_backup_codes',
  'google_workspace_admin_generate_backup_codes',
  'google_workspace_admin_invalidate_backup_codes',
]

const CREATE_OR_UPDATE_USER = [
  'google_workspace_admin_create_user',
  'google_workspace_admin_update_user',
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

const LIST_OPERATIONS = [
  'google_workspace_admin_list_users',
  'google_workspace_admin_list_licenses',
  'google_workspace_admin_list_transfer_applications',
  'google_workspace_admin_list_data_transfers',
]

/**
 * Google Workspace admin operations: user lifecycle, sign-in security, org units, licenses, and
 * data transfer. Super-admin grants, role assignments, and device wipes are left out on purpose.
 * Optional choices start empty so nothing is sent until someone picks a value.
 */
export const GoogleWorkspaceAdminBlock: BlockConfig = {
  type: 'google_workspace_admin',
  name: 'Google Workspace Admin',
  description: 'Manage Google Workspace users, sign-in security, licenses, and data transfers',
  authMode: AuthMode.OAuth,
  longDescription:
    "Create, update, suspend, delete, and restore Google Workspace users, reset passwords, sign users out, revoke app access, turn off 2-Step Verification, manage backup codes and org units, assign and remove licenses, and transfer a user's data to someone else. Connects with a Google admin account or a service account with domain-wide delegation; each operation asks only for the scope it needs.",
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
        google_workspace_admin_list_backup_codes: [
          { text: 'List backup codes of', field: 'userKey', core: true },
        ],
        google_workspace_admin_generate_backup_codes: [
          { text: 'Generate backup codes for', field: 'userKey', core: true },
        ],
        google_workspace_admin_invalidate_backup_codes: [
          { text: 'Invalidate backup codes of', field: 'userKey', core: true },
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
        { label: 'List Backup Codes', id: 'google_workspace_admin_list_backup_codes' },
        { label: 'Generate Backup Codes', id: 'google_workspace_admin_generate_backup_codes' },
        {
          label: 'Invalidate Backup Codes',
          id: 'google_workspace_admin_invalidate_backup_codes',
        },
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
      requiredScopes: getScopesForService('google-workspace-admin'),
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
    ...SERVICE_ACCOUNT_SUBBLOCKS,

    {
      id: 'userKey',
      title: 'User',
      type: 'short-input',
      placeholder: 'jane@example.com or user ID (Undelete takes the user ID only)',
      condition: { field: 'operation', value: USER_KEY_OPERATIONS },
      required: { field: 'operation', value: USER_KEY_OPERATIONS },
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
        value: ['google_workspace_admin_create_user', 'google_workspace_admin_reset_password'],
      },
      required: {
        field: 'operation',
        value: ['google_workspace_admin_create_user', 'google_workspace_admin_reset_password'],
      },
    },
    {
      id: 'changePasswordAtNextLogin',
      title: 'Require Password Change at Next Sign-In',
      type: 'switch',
      condition: {
        field: 'operation',
        value: ['google_workspace_admin_create_user', 'google_workspace_admin_reset_password'],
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
        value: ['google_workspace_admin_create_org_unit', 'google_workspace_admin_update_org_unit'],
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
        value: ['google_workspace_admin_create_org_unit', 'google_workspace_admin_update_org_unit'],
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
        value: ['google_workspace_admin_create_org_unit', 'google_workspace_admin_update_org_unit'],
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
        value: [...LICENSE_USER_OPERATIONS, 'google_workspace_admin_list_licenses'],
      },
      required: {
        field: 'operation',
        value: [...LICENSE_USER_OPERATIONS, 'google_workspace_admin_list_licenses'],
      },
    },
    {
      id: 'skuId',
      title: 'SKU ID',
      type: 'short-input',
      placeholder: '1010020027',
      condition: {
        field: 'operation',
        value: [...LICENSE_USER_OPERATIONS, 'google_workspace_admin_list_licenses'],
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
      title: 'Primary Domain or Customer ID',
      type: 'short-input',
      placeholder: 'example.com',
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
        ],
      },
    },
    {
      id: 'maxResults',
      title: 'Max Results',
      type: 'short-input',
      placeholder: 'Defaults to 100',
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
      'google_workspace_admin_list_backup_codes',
      'google_workspace_admin_generate_backup_codes',
      'google_workspace_admin_invalidate_backup_codes',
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
    ],
    config: {
      tool: (params) => params.operation,
      params: (params, context) => {
        const { licenseCustomerId, ...rest } = params
        return {
          ...rest,
          maxResults: parseOptionalNumberInput(params.maxResults, 'Max Results', {
            integer: true,
            min: 1,
            max: 1000,
          }),
          changePasswordAtNextLogin: parseOptionalBooleanInput(params.changePasswordAtNextLogin),
          showDeleted: parseOptionalBooleanInput(params.showDeleted),
          ...(mapperOperation(params, context) === 'google_workspace_admin_list_licenses'
            ? { customerId: blockFieldOrToolArg(context, licenseCustomerId, params.customerId) }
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
      description: 'Primary domain or customer ID for listing licenses',
    },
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
    },
    users: { type: 'json', description: 'Users, for List Users ([{id, primaryEmail, name, ...}])' },
    message: {
      type: 'string',
      description: 'Confirmation, for operations Google answers with no body',
    },
    tokens: {
      type: 'json',
      description: 'Apps with access, for List App Access ([{clientId, displayText, scopes}])',
    },
    verificationCodes: {
      type: 'json',
      description: 'Unused backup codes, for List Backup Codes. Each one signs the user in once',
    },
    orgUnit: {
      type: 'json',
      description:
        'Org unit, for Get, Create, and Update Org Unit (orgUnitId, name, orgUnitPath, parentOrgUnitPath, description)',
    },
    orgUnits: {
      type: 'json',
      description: 'Org units, for List Org Units ([{orgUnitId, name, orgUnitPath, ...}])',
    },
    license: {
      type: 'json',
      description:
        'License assignment, for Assign and Get License (userId, productId, productName, skuId, skuName)',
    },
    licenses: {
      type: 'json',
      description: 'License assignments, for List Licenses ([{userId, productId, skuId, ...}])',
    },
    applications: {
      type: 'json',
      description:
        'Transferable applications, for List Transfer Applications ([{id, name, transferParams}])',
    },
    transfer: {
      type: 'json',
      description:
        'Data transfer, for Transfer Data and Get Data Transfer (id, oldOwnerUserId, newOwnerUserId, overallTransferStatusCode, requestTime, applicationDataTransfers)',
    },
    transfers: {
      type: 'json',
      description:
        'Data transfers, for List Data Transfers ([{id, overallTransferStatusCode, ...}])',
    },
    nextPageToken: {
      type: 'string',
      description: 'Token for the next page of a list, or null on the last page',
    },
  },
}
