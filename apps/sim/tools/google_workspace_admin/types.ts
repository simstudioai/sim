import type {
  GoogleWorkspaceDataTransfer,
  GoogleWorkspaceLicenseAssignment,
  GoogleWorkspaceOrgUnit,
  GoogleWorkspaceTransferApplication,
  GoogleWorkspaceUser,
  GoogleWorkspaceUserProfileParams,
} from '@/tools/google_workspace_admin/utils'
import type { OutputProperty, ToolConfig, ToolResponse } from '@/tools/types'

interface AccessTokenParams {
  accessToken: string
}

interface UserKeyParams extends AccessTokenParams {
  userKey: string
}

export interface GoogleWorkspaceAdminListUsersParams extends AccessTokenParams {
  customerId?: string
  domain?: string
  query?: string
  showDeleted?: boolean
  orderBy?: string
  sortOrder?: string
  projection?: string
  customFieldMask?: string
  maxResults?: number
  pageToken?: string
}

export interface GoogleWorkspaceAdminGetUserParams extends UserKeyParams {
  projection?: string
  customFieldMask?: string
}

export interface GoogleWorkspaceAdminCreateUserParams
  extends AccessTokenParams,
    GoogleWorkspaceUserProfileParams {
  primaryEmail: string
  givenName: string
  familyName: string
  password: string
  changePasswordAtNextLogin?: boolean
  orgUnitPath?: string
  recoveryEmail?: string
  recoveryPhone?: string
}

export interface GoogleWorkspaceAdminUpdateUserParams
  extends UserKeyParams,
    GoogleWorkspaceUserProfileParams {
  primaryEmail?: string
  givenName?: string
  familyName?: string
  orgUnitPath?: string
  recoveryEmail?: string
  recoveryPhone?: string
}

export type GoogleWorkspaceAdminUserKeyParams = UserKeyParams

export interface GoogleWorkspaceAdminUndeleteUserParams extends UserKeyParams {
  orgUnitPath?: string
}

export interface GoogleWorkspaceAdminResetPasswordParams extends UserKeyParams {
  password: string
  changePasswordAtNextLogin?: boolean
}

export interface GoogleWorkspaceAdminRevokeTokenParams extends UserKeyParams {
  clientId: string
}

export interface GoogleWorkspaceAdminListOrgUnitsParams extends AccessTokenParams {
  customerId?: string
  orgUnitPath?: string
  type?: string
}

export interface GoogleWorkspaceAdminOrgUnitParams extends AccessTokenParams {
  customerId?: string
  orgUnitPath: string
}

export interface GoogleWorkspaceAdminCreateOrgUnitParams extends AccessTokenParams {
  customerId?: string
  name: string
  parentOrgUnitPath: string
  description?: string
}

export interface GoogleWorkspaceAdminUpdateOrgUnitParams extends GoogleWorkspaceAdminOrgUnitParams {
  name?: string
  parentOrgUnitPath?: string
  description?: string
}

export interface GoogleWorkspaceAdminLicenseParams extends AccessTokenParams {
  productId: string
  skuId: string
  userId: string
}

export interface GoogleWorkspaceAdminListLicensesParams extends AccessTokenParams {
  productId: string
  skuId?: string
  customerId: string
  maxResults?: number
  pageToken?: string
}

export interface GoogleWorkspaceAdminListTransferApplicationsParams extends AccessTokenParams {
  customerId?: string
  maxResults?: number
  pageToken?: string
}

export interface GoogleWorkspaceAdminCreateDataTransferParams extends AccessTokenParams {
  oldOwnerUserId: string
  newOwnerUserId: string
  applicationId: string
  applicationTransferParams?: unknown
}

export interface GoogleWorkspaceAdminGetDataTransferParams extends AccessTokenParams {
  dataTransferId: string
}

export interface GoogleWorkspaceAdminListDataTransfersParams extends AccessTokenParams {
  customerId?: string
  oldOwnerUserId?: string
  newOwnerUserId?: string
  status?: string
  maxResults?: number
  pageToken?: string
}

/** A tool that confirms an action Google answers with no body. */
export interface GoogleWorkspaceAdminMessageResponse extends ToolResponse {
  output: { message: string }
}

export interface GoogleWorkspaceAdminUserResponse extends ToolResponse {
  output: { user: GoogleWorkspaceUser }
}

export interface GoogleWorkspaceAdminListUsersResponse extends ToolResponse {
  output: { users: GoogleWorkspaceUser[]; nextPageToken: string | null }
}

export interface GoogleWorkspaceAdminListTokensResponse extends ToolResponse {
  output: {
    tokens: Array<{
      clientId: string | null
      displayText: string | null
      scopes: string[]
      anonymous: boolean | null
      nativeApp: boolean | null
    }>
  }
}

export interface GoogleWorkspaceAdminListBackupCodesResponse extends ToolResponse {
  output: { verificationCodes: string[] }
}

export interface GoogleWorkspaceAdminOrgUnitResponse extends ToolResponse {
  output: { orgUnit: GoogleWorkspaceOrgUnit }
}

export interface GoogleWorkspaceAdminListOrgUnitsResponse extends ToolResponse {
  output: { orgUnits: GoogleWorkspaceOrgUnit[] }
}

export interface GoogleWorkspaceAdminLicenseResponse extends ToolResponse {
  output: { license: GoogleWorkspaceLicenseAssignment }
}

export interface GoogleWorkspaceAdminListLicensesResponse extends ToolResponse {
  output: { licenses: GoogleWorkspaceLicenseAssignment[]; nextPageToken: string | null }
}

export interface GoogleWorkspaceAdminListTransferApplicationsResponse extends ToolResponse {
  output: { applications: GoogleWorkspaceTransferApplication[]; nextPageToken: string | null }
}

export interface GoogleWorkspaceAdminDataTransferResponse extends ToolResponse {
  output: { transfer: GoogleWorkspaceDataTransfer }
}

export interface GoogleWorkspaceAdminListDataTransfersResponse extends ToolResponse {
  output: { transfers: GoogleWorkspaceDataTransfer[]; nextPageToken: string | null }
}

/** The documented User fields every user tool returns. */
const USER_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Unique user ID, used by undelete and data transfer' },
  primaryEmail: { type: 'string', description: 'Primary email address' },
  name: {
    type: 'json',
    description: 'Name of the user',
    properties: {
      givenName: { type: 'string', description: 'First name', nullable: true },
      familyName: { type: 'string', description: 'Last name', nullable: true },
      fullName: { type: 'string', description: 'Full name', nullable: true },
    },
  },
  isAdmin: { type: 'boolean', description: 'Whether the user is a super admin', nullable: true },
  isDelegatedAdmin: {
    type: 'boolean',
    description: 'Whether the user is a delegated admin',
    nullable: true,
  },
  suspended: { type: 'boolean', description: 'Whether the account is suspended', nullable: true },
  suspensionReason: {
    type: 'string',
    description: 'Why the account is suspended, set only while suspended',
    nullable: true,
  },
  archived: { type: 'boolean', description: 'Whether the account is archived', nullable: true },
  orgUnitPath: { type: 'string', description: 'Path of the user org unit', nullable: true },
  customerId: {
    type: 'string',
    description: 'Customer ID of the Google Workspace account',
    nullable: true,
  },
  creationTime: { type: 'string', description: 'When the account was created', nullable: true },
  lastLoginTime: { type: 'string', description: 'Last sign-in time', nullable: true },
  deletionTime: {
    type: 'string',
    description: 'When the account was deleted, for deleted users',
    nullable: true,
  },
  isEnrolledIn2Sv: {
    type: 'boolean',
    description: 'Whether the user is enrolled in 2-Step Verification',
    nullable: true,
  },
  isEnforcedIn2Sv: {
    type: 'boolean',
    description: 'Whether 2-Step Verification is enforced for the user',
    nullable: true,
  },
  changePasswordAtNextLogin: {
    type: 'boolean',
    description: 'Whether the user must change their password at next sign-in',
    nullable: true,
  },
  recoveryEmail: { type: 'string', description: 'Recovery email address', nullable: true },
  recoveryPhone: { type: 'string', description: 'Recovery phone number', nullable: true },
  aliases: {
    type: 'array',
    description: 'Alias email addresses',
    items: { type: 'string', description: 'Alias email address' },
  },
  relations: {
    type: 'array',
    description: 'Relations such as manager, each with type and value',
    items: { type: 'json', description: 'Relation with type, value, and customType' },
  },
  organizations: {
    type: 'array',
    description: 'Organizations, each with fields such as department and title',
    items: { type: 'json', description: 'Organization entry' },
  },
  customSchemas: {
    type: 'json',
    description:
      'Custom schema fields, keyed by schema name. Returned with the full or custom view',
    nullable: true,
  },
}

export const USER_OUTPUT: OutputProperty = {
  type: 'json',
  description: 'The Google Workspace user',
  properties: USER_PROPERTIES,
}

export const USERS_OUTPUT: OutputProperty = {
  type: 'array',
  description: 'Google Workspace users',
  items: { type: 'object', properties: USER_PROPERTIES },
}

const ORG_UNIT_PROPERTIES: Record<string, OutputProperty> = {
  orgUnitId: { type: 'string', description: 'Unique org unit ID', nullable: true },
  name: { type: 'string', description: 'Org unit name', nullable: true },
  orgUnitPath: { type: 'string', description: 'Full path, such as /Sales/West', nullable: true },
  parentOrgUnitId: { type: 'string', description: 'Parent org unit ID', nullable: true },
  parentOrgUnitPath: { type: 'string', description: 'Parent org unit path', nullable: true },
  description: { type: 'string', description: 'Org unit description', nullable: true },
}

export const ORG_UNIT_OUTPUT: OutputProperty = {
  type: 'json',
  description: 'The organizational unit',
  properties: ORG_UNIT_PROPERTIES,
}

export const ORG_UNITS_OUTPUT: OutputProperty = {
  type: 'array',
  description: 'Organizational units',
  items: { type: 'object', properties: ORG_UNIT_PROPERTIES },
}

const LICENSE_PROPERTIES: Record<string, OutputProperty> = {
  userId: { type: 'string', description: 'Primary email of the licensed user', nullable: true },
  productId: { type: 'string', description: 'Product ID, such as Google-Apps', nullable: true },
  productName: { type: 'string', description: 'Product name', nullable: true },
  skuId: { type: 'string', description: 'SKU ID, such as 1010020027', nullable: true },
  skuName: { type: 'string', description: 'SKU name', nullable: true },
}

export const LICENSE_OUTPUT: OutputProperty = {
  type: 'json',
  description: 'The license assignment',
  properties: LICENSE_PROPERTIES,
}

export const LICENSES_OUTPUT: OutputProperty = {
  type: 'array',
  description: 'License assignments',
  items: { type: 'object', properties: LICENSE_PROPERTIES },
}

const TRANSFER_PARAMS_OUTPUT: OutputProperty = {
  type: 'array',
  description: 'Transfer parameters, each a key such as PRIVACY_LEVEL with its values',
  items: {
    type: 'object',
    properties: {
      key: { type: 'string', description: 'Parameter key', nullable: true },
      value: { type: 'array', description: 'Parameter values' },
    },
  },
}

const TRANSFER_APPLICATION_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Application ID to pass to Transfer Data', nullable: true },
  name: { type: 'string', description: 'Application name', nullable: true },
  transferParams: TRANSFER_PARAMS_OUTPUT,
}

export const TRANSFER_APPLICATIONS_OUTPUT: OutputProperty = {
  type: 'array',
  description: 'Applications that support data transfer',
  items: { type: 'object', properties: TRANSFER_APPLICATION_PROPERTIES },
}

const DATA_TRANSFER_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Data transfer ID', nullable: true },
  oldOwnerUserId: { type: 'string', description: 'User ID of the source user', nullable: true },
  newOwnerUserId: {
    type: 'string',
    description: 'User ID of the destination user',
    nullable: true,
  },
  overallTransferStatusCode: {
    type: 'string',
    description: 'Overall status of the transfer',
    nullable: true,
  },
  requestTime: { type: 'string', description: 'When the transfer was requested', nullable: true },
  applicationDataTransfers: {
    type: 'array',
    description: 'Per-application transfers',
    items: {
      type: 'object',
      properties: {
        applicationId: { type: 'string', description: 'Application ID', nullable: true },
        applicationTransferStatus: {
          type: 'string',
          description: 'Status of this application transfer',
          nullable: true,
        },
        applicationTransferParams: TRANSFER_PARAMS_OUTPUT,
      },
    },
  },
}

export const DATA_TRANSFER_OUTPUT: OutputProperty = {
  type: 'json',
  description: 'The data transfer',
  properties: DATA_TRANSFER_PROPERTIES,
}

export const DATA_TRANSFERS_OUTPUT: OutputProperty = {
  type: 'array',
  description: 'Data transfers',
  items: { type: 'object', properties: DATA_TRANSFER_PROPERTIES },
}

export const NEXT_PAGE_TOKEN_OUTPUT: OutputProperty = {
  type: 'string',
  description: 'Token for the next page, or null on the last page',
  nullable: true,
}

export const MESSAGE_OUTPUT: OutputProperty = {
  type: 'string',
  description: 'Confirmation of the action',
}

/**
 * Params create and update share for the manager, department, job title, and custom
 * schema fields. Google replaces a whole list on update, so each description says which
 * list it replaces.
 */
export const USER_PROFILE_PARAMS: ToolConfig['params'] = {
  managerEmail: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: "Manager's email address. On update this replaces the user's whole relations list",
  },
  department: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      "Department. On update, department and job title replace the user's whole organizations list, so set both",
  },
  jobTitle: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      "Job title. On update, department and job title replace the user's whole organizations list, so set both",
  },
  customSchemas: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Custom schema fields as a JSON object keyed by schema name, e.g. {"Employment": {"EmployeeType": "Contractor"}}. The schemas must already exist in the account',
  },
}
