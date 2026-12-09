import {
  ORACLE_P6_DEFAULT_LIMIT,
  ORACLE_P6_MAX_LIMIT,
  ORACLE_P6_OBJECT_TYPES,
} from '@/tools/oracle_p6/types'
import type { OAuthConfig, OutputProperty, ToolConfig } from '@/tools/types'

/** The selected credential fills the token, URL, and database; a caller can never steer them. */
export const ORACLE_P6_OAUTH = {
  required: true,
  provider: 'oracle-p6',
  credentialKind: 'service-account',
  authoritativeParams: ['instanceUrl', 'providerWorkspaceId'],
} as const satisfies OAuthConfig

export const ORACLE_P6_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'P6 sign-in resolved from the selected credential',
  },
  instanceUrl: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'P6 web services URL bound to the selected credential',
  },
  providerWorkspaceId: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'P6 database bound to the selected credential',
  },
} as const satisfies ToolConfig['params']

export const ORACLE_P6_OBJECT_TYPE_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: `P6 object type: ${ORACLE_P6_OBJECT_TYPES.map((type) => type.id).join(', ')}`,
} as const satisfies ToolConfig['params'][string]

export const ORACLE_P6_READ_PARAMS = {
  filter: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      "P6 filter expression using :eq:, :gt:, :lt:, :gte:, :lte:, :like:, :and:, :or:, and IN(...), e.g. Status :eq: 'Active'",
  },
  orderBy: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'P6 sort order, e.g. Name asc or LastUpdateDate desc',
  },
  limit: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: `Most rows to return, 1 to ${ORACLE_P6_MAX_LIMIT} (default ${ORACLE_P6_DEFAULT_LIMIT})`,
  },
} as const satisfies ToolConfig['params']

export const ORACLE_P6_PAGE_OUTPUTS = {
  count: { type: 'number', description: 'Number of rows returned' },
  truncated: {
    type: 'boolean',
    description: 'Whether P6 matched more rows than the limit; narrow the filter to see the rest',
  },
} satisfies Record<string, OutputProperty>

export const ORACLE_P6_PROJECT_PROPERTIES = {
  objectId: { type: 'number', description: 'System-generated project ObjectId', nullable: true },
  id: { type: 'string', description: 'Project ID (short code)', nullable: true },
  name: { type: 'string', description: 'Project name', nullable: true },
  status: {
    type: 'string',
    description: 'Planned, Active, Inactive, What-If, Requested, or Template',
    nullable: true,
  },
  parentEpsObjectId: { type: 'number', description: 'ObjectId of the parent EPS', nullable: true },
  dataDate: {
    type: 'string',
    description: 'Date the project status is current as of',
    nullable: true,
  },
  plannedStartDate: { type: 'string', description: 'Planned start date', nullable: true },
  startDate: { type: 'string', description: 'Summarized start date', nullable: true },
  finishDate: { type: 'string', description: 'Summarized finish date', nullable: true },
  scheduledFinishDate: {
    type: 'string',
    description: 'Early finish of the latest activity, as last scheduled',
    nullable: true,
  },
  mustFinishByDate: {
    type: 'string',
    description: 'Date all activities must finish by',
    nullable: true,
  },
  lastUpdateDate: {
    type: 'string',
    description: 'When the project was last updated',
    nullable: true,
  },
} satisfies Record<string, OutputProperty>

export const ORACLE_P6_ACTIVITY_PROPERTIES = {
  objectId: { type: 'number', description: 'System-generated activity ObjectId', nullable: true },
  id: { type: 'string', description: 'Activity ID, unique within the project', nullable: true },
  name: { type: 'string', description: 'Activity name', nullable: true },
  status: { type: 'string', description: 'Not Started, In Progress, or Completed', nullable: true },
  type: {
    type: 'string',
    description:
      'Task Dependent, Resource Dependent, Level of Effort, Start Milestone, Finish Milestone, or WBS Summary',
    nullable: true,
  },
  projectObjectId: { type: 'number', description: 'ObjectId of the project', nullable: true },
  projectId: { type: 'string', description: 'ID of the project', nullable: true },
  wbsObjectId: { type: 'number', description: 'ObjectId of the WBS element', nullable: true },
  wbsCode: { type: 'string', description: 'Code of the WBS element', nullable: true },
  startDate: { type: 'string', description: 'Current start date', nullable: true },
  finishDate: { type: 'string', description: 'Current finish date', nullable: true },
  plannedStartDate: { type: 'string', description: 'Planned start date', nullable: true },
  plannedFinishDate: { type: 'string', description: 'Planned finish date', nullable: true },
  actualStartDate: { type: 'string', description: 'Actual start date', nullable: true },
  actualFinishDate: { type: 'string', description: 'Actual finish date', nullable: true },
  percentComplete: { type: 'number', description: 'Percent complete, 0 to 100', nullable: true },
  percentCompleteType: {
    type: 'string',
    description: 'What percent complete measures: Physical, Duration, or Units',
    nullable: true,
  },
  plannedDuration: { type: 'number', description: 'Planned duration', nullable: true },
  remainingDuration: { type: 'number', description: 'Remaining duration', nullable: true },
  totalFloat: { type: 'number', description: 'Total float', nullable: true },
  isCritical: { type: 'boolean', description: 'Whether the activity is critical', nullable: true },
  lastUpdateDate: {
    type: 'string',
    description: 'When the activity was last updated',
    nullable: true,
  },
} satisfies Record<string, OutputProperty>
