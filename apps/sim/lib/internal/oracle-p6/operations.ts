import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike } from '@sim/utils/object'
import { z } from 'zod'
import { type OracleP6Connection, requestOracleP6 } from '@/lib/internal/oracle-p6/client'
import { OracleP6Error } from '@/lib/internal/oracle-p6/errors'
import {
  ORACLE_P6_DEFAULT_LIMIT,
  ORACLE_P6_MAX_LIMIT,
  ORACLE_P6_MAX_SCHEDULE_WAIT_SECONDS,
  ORACLE_P6_MAX_WRITE_OBJECTS,
  ORACLE_P6_OBJECT_TYPES,
  type OracleP6Activity,
  type OracleP6ObjectType,
  type OracleP6Project,
} from '@/tools/oracle_p6/types'
import type { ToolResponse } from '@/tools/types'

const PROJECT_FIELDS = [
  'ObjectId',
  'Id',
  'Name',
  'Status',
  'ParentEPSObjectId',
  'DataDate',
  'PlannedStartDate',
  'StartDate',
  'FinishDate',
  'ScheduledFinishDate',
  'MustFinishByDate',
  'LastUpdateDate',
] as const

const ACTIVITY_FIELDS = [
  'ObjectId',
  'Id',
  'Name',
  'Status',
  'Type',
  'ProjectObjectId',
  'ProjectId',
  'WBSObjectId',
  'WBSCode',
  'StartDate',
  'FinishDate',
  'PlannedStartDate',
  'PlannedFinishDate',
  'ActualStartDate',
  'ActualFinishDate',
  'PercentComplete',
  'PercentCompleteType',
  'PlannedDuration',
  'RemainingDuration',
  'TotalFloat',
  'IsCritical',
  'LastUpdateDate',
] as const

/** Seconds beyond the requested job wait that the request itself may take. */
const SCHEDULE_REQUEST_MARGIN_SECONDS = 30
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]*$/
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/

/** True for a local `YYYY-MM-DDTHH:MM[:SS]` naming a real instant (no 2026-02-30 or 25:00). */
function isCalendarDateTime(value: string): boolean {
  const match = DATE_TIME.exec(value)
  if (!match) return false
  const [year, month, day, hour, minute, second = 0] = match
    .slice(1)
    .map((part) => Number(part ?? 0))
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
  )
}

const emptyToUndefined = (value: unknown) =>
  value === '' || value === null || (typeof value === 'string' && !value.trim()) ? undefined : value

const optionalText = z.preprocess(emptyToUndefined, z.string().trim().max(4000).optional())
const objectIdSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER)

const objectTypeIds = ORACLE_P6_OBJECT_TYPES.map((type) => type.id) as [
  OracleP6ObjectType,
  ...OracleP6ObjectType[],
]

const connectionSchema = z.object({
  accessToken: z.string().min(1),
  instanceUrl: z.string().min(1),
  providerWorkspaceId: z.string().min(1),
})

const readSchema = connectionSchema.extend({
  filter: optionalText,
  orderBy: optionalText,
  limit: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(ORACLE_P6_MAX_LIMIT).optional()
  ),
})

const listActivitiesSchema = readSchema
  .extend({ projectObjectId: z.preprocess(emptyToUndefined, objectIdSchema.optional()) })
  .refine(
    (input) => input.projectObjectId === undefined || !/:or:/i.test(input.filter ?? ''),
    'A filter combined with a project cannot use :or:; list each condition separately or filter on ProjectObjectId yourself'
  )

const queryObjectsSchema = readSchema.extend({
  objectType: z.enum(objectTypeIds),
  fields: z
    .string()
    .transform((value) =>
      value
        .split(',')
        .map((field) => field.trim())
        .filter(Boolean)
    )
    .refine((fields) => fields.length > 0, 'Name at least one P6 field to return')
    .refine(
      (fields) => fields.every((field) => FIELD_NAME.test(field)),
      'Fields must be P6 field names separated by commas, e.g. ObjectId,Name'
    ),
})

const writeObjectsSchema = z
  .array(z.record(z.string(), z.unknown()))
  .min(1, 'Provide at least one object')
  .max(ORACLE_P6_MAX_WRITE_OBJECTS, `Send at most ${ORACLE_P6_MAX_WRITE_OBJECTS} objects per call`)

const createObjectsSchema = connectionSchema.extend({
  objectType: z.enum(objectTypeIds),
  objects: writeObjectsSchema,
})

const updateObjectsSchema = connectionSchema.extend({
  objectType: z.enum(objectTypeIds),
  objects: writeObjectsSchema.refine(
    (objects) => objects.every((object) => objectIdSchema.safeParse(object.ObjectId).success),
    'Every object to update needs its ObjectId'
  ),
})

const deleteObjectSchema = connectionSchema.extend({
  objectType: z.enum(objectTypeIds),
  objectId: objectIdSchema,
})

const scheduleProjectSchema = connectionSchema.extend({
  projectObjectId: objectIdSchema,
  dataDate: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .trim()
      .refine(
        isCalendarDateTime,
        'Data date must be a real date and time, e.g. 2026-03-02T08:00:00'
      )
      .optional()
  ),
  waitSeconds: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(0).max(ORACLE_P6_MAX_SCHEDULE_WAIT_SECONDS).optional()
  ),
})

function connectionOf(input: z.infer<typeof connectionSchema>): OracleP6Connection {
  return {
    accessToken: input.accessToken,
    instanceUrl: input.instanceUrl,
    databaseName: input.providerWorkspaceId,
  }
}

/** Reads a P6 list (a bare JSON array) and keeps at most `limit` rows. */
async function readRows(
  input: z.infer<typeof readSchema>,
  path: string,
  fields: readonly string[],
  filter: string | undefined,
  signal?: AbortSignal
): Promise<{ rows: Record<string, unknown>[]; count: number; truncated: boolean }> {
  const body = await requestOracleP6(
    connectionOf(input),
    {
      method: 'GET',
      path,
      query: { Fields: fields.join(','), Filter: filter, OrderBy: input.orderBy },
    },
    signal
  )
  if (!Array.isArray(body)) {
    throw new OracleP6Error('Oracle P6 returned an unexpected response for a list', 502)
  }
  const limit = input.limit ?? ORACLE_P6_DEFAULT_LIMIT
  const rows = body.filter(isRecordLike).slice(0, limit)
  return { rows, count: rows.length, truncated: body.length > limit }
}

function mapProject(row: Record<string, unknown>): OracleP6Project {
  return {
    objectId: toNumberOrNull(row.ObjectId),
    id: toStringOrNull(row.Id),
    name: toStringOrNull(row.Name),
    status: toStringOrNull(row.Status),
    parentEpsObjectId: toNumberOrNull(row.ParentEPSObjectId),
    dataDate: toStringOrNull(row.DataDate),
    plannedStartDate: toStringOrNull(row.PlannedStartDate),
    startDate: toStringOrNull(row.StartDate),
    finishDate: toStringOrNull(row.FinishDate),
    scheduledFinishDate: toStringOrNull(row.ScheduledFinishDate),
    mustFinishByDate: toStringOrNull(row.MustFinishByDate),
    lastUpdateDate: toStringOrNull(row.LastUpdateDate),
  }
}

function mapActivity(row: Record<string, unknown>): OracleP6Activity {
  return {
    objectId: toNumberOrNull(row.ObjectId),
    id: toStringOrNull(row.Id),
    name: toStringOrNull(row.Name),
    status: toStringOrNull(row.Status),
    type: toStringOrNull(row.Type),
    projectObjectId: toNumberOrNull(row.ProjectObjectId),
    projectId: toStringOrNull(row.ProjectId),
    wbsObjectId: toNumberOrNull(row.WBSObjectId),
    wbsCode: toStringOrNull(row.WBSCode),
    startDate: toStringOrNull(row.StartDate),
    finishDate: toStringOrNull(row.FinishDate),
    plannedStartDate: toStringOrNull(row.PlannedStartDate),
    plannedFinishDate: toStringOrNull(row.PlannedFinishDate),
    actualStartDate: toStringOrNull(row.ActualStartDate),
    actualFinishDate: toStringOrNull(row.ActualFinishDate),
    percentComplete: toNumberOrNull(row.PercentComplete),
    percentCompleteType: toStringOrNull(row.PercentCompleteType),
    plannedDuration: toNumberOrNull(row.PlannedDuration),
    remainingDuration: toNumberOrNull(row.RemainingDuration),
    totalFloat: toNumberOrNull(row.TotalFloat),
    isCritical: toBooleanOrNull(row.IsCritical),
    lastUpdateDate: toStringOrNull(row.LastUpdateDate),
  }
}

function idString(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return toStringOrNull(value)
}

const ORACLE_P6_TOOL_IDS = [
  'oracle_p6_create_objects',
  'oracle_p6_delete_object',
  'oracle_p6_list_activities',
  'oracle_p6_list_projects',
  'oracle_p6_query_objects',
  'oracle_p6_schedule_project',
  'oracle_p6_update_objects',
] as const

type OracleP6ToolId = (typeof ORACLE_P6_TOOL_IDS)[number]

export function isOracleP6ToolId(toolId: string): toolId is OracleP6ToolId {
  return (ORACLE_P6_TOOL_IDS as readonly string[]).includes(toolId)
}

/** Validates one tool call's input and runs it against P6. */
export async function executeOracleP6Operation(
  toolId: OracleP6ToolId,
  rawInput: unknown,
  signal?: AbortSignal
): Promise<ToolResponse> {
  switch (toolId) {
    case 'oracle_p6_list_projects': {
      const input = readSchema.parse(rawInput)
      const { rows, count, truncated } = await readRows(
        input,
        'project',
        PROJECT_FIELDS,
        input.filter,
        signal
      )
      return { success: true, output: { projects: rows.map(mapProject), count, truncated } }
    }
    case 'oracle_p6_list_activities': {
      const input = listActivitiesSchema.parse(rawInput)
      const projectFilter =
        input.projectObjectId === undefined
          ? undefined
          : `ProjectObjectId :eq: ${input.projectObjectId}`
      const filter = [projectFilter, input.filter].filter(Boolean).join(' :and: ') || undefined
      const { rows, count, truncated } = await readRows(
        input,
        'activity',
        ACTIVITY_FIELDS,
        filter,
        signal
      )
      return { success: true, output: { activities: rows.map(mapActivity), count, truncated } }
    }
    case 'oracle_p6_query_objects': {
      const input = queryObjectsSchema.parse(rawInput)
      const { rows, count, truncated } = await readRows(
        input,
        input.objectType,
        input.fields,
        input.filter,
        signal
      )
      return { success: true, output: { objects: rows, count, truncated } }
    }
    case 'oracle_p6_create_objects': {
      const input = createObjectsSchema.parse(rawInput)
      const body = await requestOracleP6(
        connectionOf(input),
        { method: 'POST', path: input.objectType, body: input.objects },
        signal
      )
      if (!Array.isArray(body)) {
        throw new OracleP6Error('Oracle P6 returned an unexpected response for a create', 502)
      }
      const objectIds = body.map(idString).filter((id): id is string => id !== null)
      return { success: true, output: { objectIds } }
    }
    case 'oracle_p6_update_objects': {
      const input = updateObjectsSchema.parse(rawInput)
      const body = await requestOracleP6(
        connectionOf(input),
        { method: 'PUT', path: input.objectType, body: input.objects },
        signal
      )
      return { success: true, output: { updated: body === true } }
    }
    case 'oracle_p6_delete_object': {
      const input = deleteObjectSchema.parse(rawInput)
      const body = await requestOracleP6(
        connectionOf(input),
        { method: 'DELETE', path: input.objectType, query: { ObjectId: String(input.objectId) } },
        signal
      )
      return { success: true, output: { deleted: body === true } }
    }
    case 'oracle_p6_schedule_project': {
      const input = scheduleProjectSchema.parse(rawInput)
      const waitSeconds = input.waitSeconds ?? 0
      const body = await requestOracleP6(
        connectionOf(input),
        {
          method: 'POST',
          path: 'job/schedule',
          body: {
            ProjectObjectId: [input.projectObjectId],
            ...(input.dataDate ? { NewDataDate: input.dataDate } : {}),
            Timeout: waitSeconds,
          },
          timeoutMs: (waitSeconds + SCHEDULE_REQUEST_MARGIN_SECONDS) * 1000,
        },
        signal
      )
      if (!isRecordLike(body)) {
        throw new OracleP6Error('Oracle P6 returned an unexpected response for a schedule job', 502)
      }
      return {
        success: true,
        output: { jobId: idString(body.JobId), jobStatus: toStringOrNull(body.JobStatus) },
      }
    }
  }
}
