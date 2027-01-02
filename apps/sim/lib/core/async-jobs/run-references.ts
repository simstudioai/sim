import { asyncJobs } from '@sim/db/schema'
import { or, type SQL, sql } from 'drizzle-orm'

/** Every place a background job names a run it carries or resumes, whichever type of job it is. */
export const JOB_RUN_ID_FIELDS: readonly SQL[] = [
  sql`${asyncJobs.metadata} ->> 'executionId'`,
  sql`${asyncJobs.metadata} -> 'correlation' ->> 'executionId'`,
  sql`${asyncJobs.payload} ->> 'executionId'`,
  sql`${asyncJobs.payload} ->> 'parentExecutionId'`,
  sql`${asyncJobs.payload} ->> 'resumeExecutionId'`,
  sql`${asyncJobs.payload} -> 'correlation' ->> 'executionId'`,
]

/** Jobs that name one of `runIds`, which must not be empty. */
export function jobNamesRuns(runIds: readonly string[]): SQL | undefined {
  return or(...JOB_RUN_ID_FIELDS.map((field) => sql`${field} IN ${runIds}`))
}
