import type { UserFile } from '@/executor/types'
import type { OutputProperty, ToolResponse } from '@/tools/types'

interface PowerBIAuthParams {
  accessToken: string
}

export interface PowerBIGroupParams extends PowerBIAuthParams {
  groupId: string
}

export interface PowerBIDatasetParams extends PowerBIGroupParams {
  datasetId: string
}

export interface PowerBIListWorkspacesParams extends PowerBIAuthParams {
  top?: number
  skip?: number
  filter?: string
}

export interface PowerBIGetReportParams extends PowerBIGroupParams {
  reportId: string
}

export interface PowerBIExecuteQueryParams extends PowerBIDatasetParams {
  query: string
  includeNulls?: boolean
}

type PowerBINotifyOption = 'NoNotification' | 'MailOnFailure' | 'MailOnCompletion'

export interface PowerBIRefreshObject {
  table: string
  partition?: string
}

export interface PowerBIRefreshDatasetParams extends PowerBIDatasetParams {
  notifyOption?: PowerBINotifyOption
  type?: string
  commitMode?: string
  objects?: PowerBIRefreshObject[] | string
  applyRefreshPolicy?: boolean
  effectiveDate?: string
  maxParallelism?: number
  retryCount?: number
  timeout?: string
}

export interface PowerBIRefreshParams extends PowerBIDatasetParams {
  refreshId: string
}

export interface PowerBIUpdateRefreshScheduleParams extends PowerBIDatasetParams {
  enabled?: boolean
  days?: string[] | string
  times?: string[] | string
  localTimeZoneId?: string
  notifyOption?: string
}

export interface PowerBIParameterUpdate {
  name: string
  newValue: string
}

export interface PowerBIUpdateParametersParams extends PowerBIDatasetParams {
  updateDetails: PowerBIParameterUpdate[] | string
}

export interface PowerBIListWorkspaceUsersParams extends PowerBIGroupParams {
  top?: number
  skip?: number
}

export interface PowerBIExportReportParams extends PowerBIGetReportParams {
  format: string
  pageNames?: string[]
  reportLevelFilter?: string
  locale?: string
  includeHiddenPages?: boolean
  fileName?: string
  timeoutSeconds?: number
}

export interface PowerBIExportReportResponse extends ToolResponse {
  output: {
    file: UserFile
    exportId: string
    reportName: string | null
    format: string
  }
}

export interface PowerBIGetRefreshHistoryParams extends PowerBIDatasetParams {
  top?: number
}

export interface PowerBIWorkspace {
  id: string
  name: string
  isReadOnly: boolean | null
  isOnDedicatedCapacity: boolean | null
  capacityId: string | null
  defaultDatasetStorageFormat: string | null
  dataflowStorageId: string | null
}

export interface PowerBIReport {
  id: string
  name: string
  datasetId: string | null
  reportType: string | null
  webUrl: string | null
  embedUrl: string | null
  description: string | null
  format: string | null
  isOwnedByMe: boolean | null
  appId: string | null
  originalReportId: string | null
}

export interface PowerBIDataset {
  id: string
  name: string
  createdDate: string | null
  description: string | null
  targetStorageMode: string | null
  configuredBy: string | null
  isRefreshable: boolean | null
  isEffectiveIdentityRequired: boolean | null
  isEffectiveIdentityRolesRequired: boolean | null
  isOnPremGatewayRequired: boolean | null
  addRowsAPIEnabled: boolean | null
  webUrl: string | null
  isInPlaceSharingEnabled: boolean | null
  createReportEmbedURL: string | null
  qnaEmbedURL: string | null
  contentProviderType: string | null
}

interface PowerBIRefreshAttempt {
  attemptId: number | null
  type: string | null
  startTime: string | null
  endTime: string | null
  serviceExceptionJson: string | null
}

export interface PowerBIRefresh {
  requestId: string | null
  refreshType: string | null
  status: string | null
  extendedStatus: string | null
  startTime: string | null
  endTime: string | null
  serviceExceptionJson: string | null
  refreshAttempts: PowerBIRefreshAttempt[]
}

interface PowerBIRefreshEngineMessage {
  code: string | null
  message: string | null
  type: string | null
}

interface PowerBIRefreshObjectStatus {
  table: string | null
  partition: string | null
  status: string | null
}

export interface PowerBIRefreshDetails {
  startTime: string | null
  endTime: string | null
  type: string | null
  commitMode: string | null
  status: string | null
  extendedStatus: string | null
  currentRefreshType: string | null
  numberOfAttempts: number | null
  initiatedBy: string | null
  serviceExceptionJson: string | null
  objects: PowerBIRefreshObjectStatus[]
  messages: PowerBIRefreshEngineMessage[]
  refreshAttempts: PowerBIRefreshAttempt[]
}

export interface PowerBIReportPage {
  name: string
  displayName: string | null
  order: number | null
}

export interface PowerBIRefreshSchedule {
  days: string[]
  times: string[]
  enabled: boolean | null
  localTimeZoneId: string | null
  notifyOption: string | null
}

export interface PowerBIParameter {
  name: string
  type: string | null
  isRequired: boolean | null
  currentValue: string | null
  suggestedValues: string[]
}

interface PowerBIDatasourceConnectionDetails {
  server: string | null
  database: string | null
  url: string | null
  path: string | null
  kind: string | null
  account: string | null
  domain: string | null
  emailAddress: string | null
  loginServer: string | null
  classInfo: string | null
}

export interface PowerBIDatasource {
  datasourceType: string | null
  datasourceId: string | null
  gatewayId: string | null
  connectionDetails: PowerBIDatasourceConnectionDetails | null
}

export interface PowerBIWorkspaceUser {
  identifier: string | null
  displayName: string | null
  emailAddress: string | null
  groupUserAccessRight: string | null
  principalType: string | null
  userType: string | null
}

export interface PowerBIQueryError {
  scope: 'response' | 'query' | 'table'
  code: string | null
  message: string | null
  details: unknown | null
}

interface PowerBIInformationProtectionLabel {
  id: string | null
  name: string | null
}

export interface PowerBIListWorkspacesResponse extends ToolResponse {
  output: { workspaces: PowerBIWorkspace[]; workspaceCount: number }
}

export interface PowerBIListReportsResponse extends ToolResponse {
  output: { reports: PowerBIReport[]; reportCount: number }
}

export interface PowerBIGetReportResponse extends ToolResponse {
  output: { report: PowerBIReport }
}

export interface PowerBIListDatasetsResponse extends ToolResponse {
  output: { datasets: PowerBIDataset[]; datasetCount: number }
}

export interface PowerBIGetDatasetResponse extends ToolResponse {
  output: { dataset: PowerBIDataset }
}

export interface PowerBIExecuteQueryResponse extends ToolResponse {
  output: {
    rows: Record<string, unknown>[]
    rowCount: number
    errors: PowerBIQueryError[]
    incomplete: boolean
    informationProtectionLabel: PowerBIInformationProtectionLabel | null
  }
}

export interface PowerBIRefreshDatasetResponse extends ToolResponse {
  output: { accepted: boolean; requestId: string | null; location: string | null }
}

export interface PowerBIGetRefreshHistoryResponse extends ToolResponse {
  output: { refreshes: PowerBIRefresh[]; refreshCount: number }
}

export interface PowerBIGetRefreshDetailsResponse extends ToolResponse {
  output: { refreshDetails: PowerBIRefreshDetails; inProgress: boolean }
}

export interface PowerBICancelRefreshResponse extends ToolResponse {
  output: { cancelled: boolean }
}

export interface PowerBIListReportPagesResponse extends ToolResponse {
  output: { pages: PowerBIReportPage[]; pageCount: number }
}

export interface PowerBIGetRefreshScheduleResponse extends ToolResponse {
  output: { schedule: PowerBIRefreshSchedule }
}

export interface PowerBIUpdateResponse extends ToolResponse {
  output: { updated: boolean }
}

export interface PowerBIGetParametersResponse extends ToolResponse {
  output: { parameters: PowerBIParameter[]; parameterCount: number }
}

export interface PowerBIGetDatasourcesResponse extends ToolResponse {
  output: { datasources: PowerBIDatasource[]; datasourceCount: number }
}

export interface PowerBIListWorkspaceUsersResponse extends ToolResponse {
  output: { users: PowerBIWorkspaceUser[]; userCount: number }
}

const nullableString = { type: 'string', nullable: true } as const
const nullableBoolean = { type: 'boolean', nullable: true } as const

export const POWERBI_WORKSPACE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Workspace ID' },
  name: { type: 'string', description: 'Workspace name' },
  isReadOnly: { ...nullableBoolean, description: 'Whether the workspace is read-only' },
  isOnDedicatedCapacity: {
    ...nullableBoolean,
    description: 'Whether dedicated capacity is assigned',
  },
  capacityId: { ...nullableString, description: 'Assigned capacity ID, when available' },
  defaultDatasetStorageFormat: {
    ...nullableString,
    description: 'Default semantic model storage format (Small or Large) on dedicated capacity',
  },
  dataflowStorageId: {
    ...nullableString,
    optional: true,
    description: 'Power BI dataflow storage account ID, when assigned',
  },
} satisfies Record<string, OutputProperty>

export const POWERBI_REPORT_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Report ID' },
  name: { type: 'string', description: 'Report name' },
  datasetId: {
    ...nullableString,
    description: 'Semantic model ID; unavailable for paginated reports',
  },
  reportType: { ...nullableString, description: 'Provider report type' },
  webUrl: { ...nullableString, description: 'Report URL in Power BI' },
  embedUrl: { ...nullableString, description: 'Report embed URL' },
  description: { ...nullableString, description: 'Report description, when available' },
  format: {
    ...nullableString,
    optional: true,
    description: 'Report definition format (PBIR, PBIRLegacy, or RDL), when available',
  },
  isOwnedByMe: {
    ...nullableBoolean,
    optional: true,
    description: 'Whether the caller can modify or copy the report, when available',
  },
  appId: {
    ...nullableString,
    optional: true,
    description: 'App ID, present only when the report belongs to an app',
  },
  originalReportId: {
    ...nullableString,
    optional: true,
    description: 'Source report ID when the workspace is published as an app',
  },
} satisfies Record<string, OutputProperty>

export const POWERBI_DATASET_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Semantic model ID' },
  name: { type: 'string', description: 'Semantic model name' },
  createdDate: {
    ...nullableString,
    description: 'Semantic model creation timestamp, when available',
  },
  description: { ...nullableString, description: 'Semantic model description, when available' },
  targetStorageMode: {
    ...nullableString,
    description: 'Semantic model storage mode, when available',
  },
  configuredBy: { ...nullableString, description: 'Semantic model owner, when available' },
  isRefreshable: {
    ...nullableBoolean,
    description: 'Provider Import-mode refresh indicator, when available',
  },
  isEffectiveIdentityRequired: {
    ...nullableBoolean,
    description: 'Whether an effective identity is required for embedding',
  },
  isEffectiveIdentityRolesRequired: {
    ...nullableBoolean,
    description: 'Whether effective identity roles are required',
  },
  isOnPremGatewayRequired: {
    ...nullableBoolean,
    description: 'Whether an on-premises gateway is required',
  },
  addRowsAPIEnabled: {
    ...nullableBoolean,
    description: 'Whether adding rows through the API is enabled',
  },
  webUrl: { ...nullableString, description: 'Semantic model URL in Power BI, when available' },
  isInPlaceSharingEnabled: {
    ...nullableBoolean,
    optional: true,
    description: 'Whether external users can consume the model in their own tenant, when available',
  },
  createReportEmbedURL: {
    ...nullableString,
    optional: true,
    description: 'Create-report embed URL, when available',
  },
  qnaEmbedURL: { ...nullableString, optional: true, description: 'Q&A embed URL, when available' },
  contentProviderType: {
    ...nullableString,
    optional: true,
    description: 'Content provider type, for example PbixInImportMode, when available',
  },
} satisfies Record<string, OutputProperty>

const REFRESH_ATTEMPTS_OUTPUT = {
  type: 'array',
  description: 'Refresh attempts supplied by the provider',
  items: {
    type: 'object',
    properties: {
      attemptId: {
        type: 'number',
        nullable: true,
        description: 'Refresh attempt index',
      },
      type: { ...nullableString, description: 'Refresh attempt type: Data or Query' },
      startTime: { ...nullableString, description: 'Attempt start timestamp' },
      endTime: { ...nullableString, description: 'Attempt end timestamp, when available' },
      serviceExceptionJson: {
        ...nullableString,
        description: 'Serialized provider failure details, when available',
      },
    },
  },
} satisfies OutputProperty

export const POWERBI_REFRESH_OUTPUT_PROPERTIES = {
  requestId: { ...nullableString, description: 'Provider refresh request ID' },
  refreshType: { ...nullableString, description: 'Provider refresh trigger type' },
  status: {
    ...nullableString,
    description: 'Unknown (unknown or in progress), Completed, Failed, Disabled, or Cancelled',
  },
  extendedStatus: {
    ...nullableString,
    optional: true,
    description: 'Detailed status that augments status, when supplied',
  },
  startTime: { ...nullableString, description: 'Refresh start timestamp in UTC' },
  endTime: { ...nullableString, description: 'Refresh end timestamp in UTC, when available' },
  serviceExceptionJson: {
    ...nullableString,
    description: 'Serialized provider failure details, when available',
  },
  refreshAttempts: REFRESH_ATTEMPTS_OUTPUT,
} satisfies Record<string, OutputProperty>

export const POWERBI_QUERY_ERROR_OUTPUT_PROPERTIES = {
  scope: { type: 'string', description: 'Error scope: response, query, or table' },
  code: { ...nullableString, description: 'Provider error code' },
  message: { ...nullableString, description: 'Direct provider error message, when supplied' },
  details: {
    type: 'json',
    nullable: true,
    description: 'Dynamic nested provider error details, when supplied',
  },
} satisfies Record<string, OutputProperty>

export const POWERBI_INFORMATION_PROTECTION_LABEL_OUTPUT_PROPERTIES = {
  id: { ...nullableString, description: 'Information protection label ID' },
  name: { ...nullableString, description: 'Information protection label name' },
} satisfies Record<string, OutputProperty>

export const POWERBI_REFRESH_DETAILS_OUTPUT_PROPERTIES = {
  startTime: { ...nullableString, description: 'Refresh start timestamp' },
  endTime: { ...nullableString, description: 'Refresh end timestamp; empty while in progress' },
  type: {
    ...nullableString,
    description: 'Processing type, for example Full, Calculate, DataOnly, or Automatic',
  },
  commitMode: { ...nullableString, description: 'Commit mode: Transactional or PartialBatch' },
  status: {
    ...nullableString,
    description:
      'General status: Unknown (unknown or in progress), Completed, Failed, or Disabled; an enhanced refresh in progress can also report InProgress',
  },
  extendedStatus: {
    ...nullableString,
    description:
      'Detailed status: Unknown, NotStarted, InProgress, Completed, TimedOut, Failed, Disabled, or Cancelled',
  },
  currentRefreshType: {
    ...nullableString,
    description: 'Processing type of the current iteration, useful with PartialBatch',
  },
  numberOfAttempts: {
    type: 'number',
    nullable: true,
    description: 'Number of attempts for the refresh request',
  },
  initiatedBy: {
    ...nullableString,
    description: 'What started the refresh, for example ViaEnhancedApi, ViaApi, or Scheduled',
  },
  serviceExceptionJson: {
    ...nullableString,
    description: 'Serialized service exception details, when any',
  },
  objects: {
    type: 'array',
    description: 'Tables and partitions included in the refresh, with their status',
    items: {
      type: 'object',
      properties: {
        table: { ...nullableString, description: 'Table name' },
        partition: { ...nullableString, description: 'Partition name, when one was targeted' },
        status: { ...nullableString, description: 'Object refresh status, when supplied' },
      },
    },
  },
  messages: {
    type: 'array',
    description: 'Engine error and warning messages',
    items: {
      type: 'object',
      properties: {
        code: { ...nullableString, description: 'Error code in hex format, when supplied' },
        message: { ...nullableString, description: 'Error or warning message text' },
        type: { ...nullableString, description: 'Error or Warning' },
      },
    },
  },
  refreshAttempts: REFRESH_ATTEMPTS_OUTPUT,
} satisfies Record<string, OutputProperty>

export const POWERBI_REPORT_PAGE_OUTPUT_PROPERTIES = {
  name: {
    type: 'string',
    description: 'Page name (the ReportSection ID used by Export Report)',
  },
  displayName: { ...nullableString, description: 'Page display name' },
  order: { type: 'number', nullable: true, description: 'Page order in the report' },
} satisfies Record<string, OutputProperty>

export const POWERBI_REFRESH_SCHEDULE_OUTPUT_PROPERTIES = {
  days: {
    type: 'array',
    description: 'Days the refresh runs, for example Monday',
    items: { type: 'string' },
  },
  times: {
    type: 'array',
    description: 'Times of day the refresh runs, in hh:mm',
    items: { type: 'string' },
  },
  enabled: { ...nullableBoolean, description: 'Whether scheduled refresh is enabled' },
  localTimeZoneId: { ...nullableString, description: 'Time zone ID of the schedule, e.g. UTC' },
  notifyOption: {
    ...nullableString,
    description: 'Notification on scheduled refresh failure: NoNotification or MailOnFailure',
  },
} satisfies Record<string, OutputProperty>

export const POWERBI_PARAMETER_OUTPUT_PROPERTIES = {
  name: { type: 'string', description: 'Parameter name' },
  type: {
    ...nullableString,
    description: 'Parameter type, for example Text, Number, DateTime, Logical, or Any',
  },
  isRequired: { ...nullableBoolean, description: 'Whether the parameter is required' },
  currentValue: { ...nullableString, description: 'Current value, as text' },
  suggestedValues: {
    type: 'array',
    description: 'Suggested values, when defined',
    items: { type: 'string' },
  },
} satisfies Record<string, OutputProperty>

export const POWERBI_DATASOURCE_OUTPUT_PROPERTIES = {
  datasourceType: { ...nullableString, description: 'Data source type, for example Sql or File' },
  datasourceId: {
    ...nullableString,
    description: 'Bound gateway data source ID; empty when not bound to a gateway',
  },
  gatewayId: {
    ...nullableString,
    description: 'Bound gateway ID; empty when not bound to a gateway',
  },
  connectionDetails: {
    type: 'object',
    nullable: true,
    description: 'Connection details; which fields are set depends on the data source type',
    properties: {
      server: { ...nullableString, description: 'Connection server' },
      database: { ...nullableString, description: 'Connection database' },
      url: { ...nullableString, description: 'Connection URL' },
      path: { ...nullableString, description: 'Connection path' },
      kind: { ...nullableString, description: 'Connection kind' },
      account: { ...nullableString, description: 'Connection account' },
      domain: { ...nullableString, description: 'Connection domain' },
      emailAddress: { ...nullableString, description: 'Connection email address' },
      loginServer: { ...nullableString, description: 'Connection login server' },
      classInfo: { ...nullableString, description: 'Connection class information' },
    },
  },
} satisfies Record<string, OutputProperty>

export const POWERBI_WORKSPACE_USER_OUTPUT_PROPERTIES = {
  identifier: {
    ...nullableString,
    description: 'Principal identifier: the UPN for users, otherwise the object ID',
  },
  displayName: { ...nullableString, description: 'Principal display name' },
  emailAddress: { ...nullableString, description: 'Email address, for users' },
  groupUserAccessRight: {
    ...nullableString,
    description: 'Workspace role: Admin, Member, Contributor, Viewer, or None',
  },
  principalType: { ...nullableString, description: 'Principal type: User, Group, App, or None' },
  userType: { ...nullableString, optional: true, description: 'User type, when supplied' },
} satisfies Record<string, OutputProperty>
