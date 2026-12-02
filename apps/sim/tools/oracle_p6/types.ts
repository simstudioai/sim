import type { ToolResponse } from '@/tools/types'

/**
 * P6 EPPM REST services the generic object tools reach. Each one supports read
 * (`GET`), create (`POST`), update (`PUT`), and delete (`DELETE`) on its own path.
 */
export const ORACLE_P6_OBJECT_TYPES = [
  { id: 'activity', label: 'Activity' },
  { id: 'activityCode', label: 'Activity Code' },
  { id: 'activityCodeAssignment', label: 'Activity Code Assignment' },
  { id: 'activityStep', label: 'Activity Step' },
  { id: 'baselineProject', label: 'Baseline Project' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'eps', label: 'EPS' },
  { id: 'project', label: 'Project' },
  { id: 'relationship', label: 'Relationship' },
  { id: 'resource', label: 'Resource' },
  { id: 'resourceAssignment', label: 'Resource Assignment' },
  { id: 'udfType', label: 'UDF Type' },
  { id: 'udfValue', label: 'UDF Value' },
  { id: 'wbs', label: 'WBS' },
] as const

export type OracleP6ObjectType = (typeof ORACLE_P6_OBJECT_TYPES)[number]['id']

/** Rows a read returns by default, and the most a caller may ask for. */
export const ORACLE_P6_DEFAULT_LIMIT = 500
export const ORACLE_P6_MAX_LIMIT = 5000

/** Objects one create or update call may send. */
export const ORACLE_P6_MAX_WRITE_OBJECTS = 500

/** Longest the schedule tool waits for P6 to finish the job before returning its status. */
export const ORACLE_P6_MAX_SCHEDULE_WAIT_SECONDS = 120

interface OracleP6AuthParams {
  accessToken: string
  instanceUrl: string
  providerWorkspaceId: string
}

interface OracleP6ReadParams extends OracleP6AuthParams {
  filter?: string
  orderBy?: string
  limit?: number
}

export type OracleP6ListProjectsParams = OracleP6ReadParams

export interface OracleP6ListActivitiesParams extends OracleP6ReadParams {
  projectObjectId?: number
}

export interface OracleP6QueryObjectsParams extends OracleP6ReadParams {
  objectType: OracleP6ObjectType
  fields: string
}

export interface OracleP6CreateObjectsParams extends OracleP6AuthParams {
  objectType: OracleP6ObjectType
  objects: Record<string, unknown>[]
}

export interface OracleP6UpdateObjectsParams extends OracleP6AuthParams {
  objectType: OracleP6ObjectType
  objects: Record<string, unknown>[]
}

export interface OracleP6DeleteObjectParams extends OracleP6AuthParams {
  objectType: OracleP6ObjectType
  objectId: number
}

export interface OracleP6ScheduleProjectParams extends OracleP6AuthParams {
  projectObjectId: number
  dataDate?: string
  waitSeconds?: number
}

export interface OracleP6Project {
  objectId: number | null
  id: string | null
  name: string | null
  status: string | null
  parentEpsObjectId: number | null
  dataDate: string | null
  plannedStartDate: string | null
  startDate: string | null
  finishDate: string | null
  scheduledFinishDate: string | null
  mustFinishByDate: string | null
  lastUpdateDate: string | null
}

export interface OracleP6Activity {
  objectId: number | null
  id: string | null
  name: string | null
  status: string | null
  type: string | null
  projectObjectId: number | null
  projectId: string | null
  wbsObjectId: number | null
  wbsCode: string | null
  startDate: string | null
  finishDate: string | null
  plannedStartDate: string | null
  plannedFinishDate: string | null
  actualStartDate: string | null
  actualFinishDate: string | null
  percentComplete: number | null
  percentCompleteType: string | null
  plannedDuration: number | null
  remainingDuration: number | null
  totalFloat: number | null
  isCritical: boolean | null
  lastUpdateDate: string | null
}

interface OracleP6PageOutput {
  count: number
  truncated: boolean
}

export interface OracleP6ListProjectsResponse extends ToolResponse {
  output: OracleP6PageOutput & { projects: OracleP6Project[] }
}

export interface OracleP6ListActivitiesResponse extends ToolResponse {
  output: OracleP6PageOutput & { activities: OracleP6Activity[] }
}

export interface OracleP6QueryObjectsResponse extends ToolResponse {
  output: OracleP6PageOutput & { objects: Record<string, unknown>[] }
}

export interface OracleP6CreateObjectsResponse extends ToolResponse {
  output: { objectIds: string[] }
}

export interface OracleP6UpdateObjectsResponse extends ToolResponse {
  output: { updated: boolean }
}

export interface OracleP6DeleteObjectResponse extends ToolResponse {
  output: { deleted: boolean }
}

export interface OracleP6ScheduleProjectResponse extends ToolResponse {
  output: { jobId: string | null; jobStatus: string | null }
}
