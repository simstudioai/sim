import {
  type Job,
  type JobType,
  STALE_PENDING_JOB_ERROR,
  WORKSPACE_EXECUTION_JOB_TYPES,
} from '@/lib/core/async-jobs/types'
import { isTimeoutErrorMessage } from '@/lib/core/execution-limits/types'

/** Stands in for a run's error Sim did not write, which can repeat a value the run resolved. */
export const RUN_FAILED_REASON = 'The run failed. Open the run log for details.'
/** {@link RUN_FAILED_REASON} for a resume, which continues a run that paused. */
export const RESUME_FAILED_REASON = 'The resume failed. Open the run log for details.'

const WORKFLOW_JOB_TYPES: ReadonlySet<JobType> = new Set(WORKSPACE_EXECUTION_JOB_TYPES)

/**
 * A background job's error as a reader may see it. A job that runs a workflow fails with whatever
 * its run threw, which can repeat a value the run resolved from a secret, so its text is returned
 * only when Sim wrote it. A failure the run recorded counts only when Sim marked it
 * ({@link Job.errorWrittenBySim}); a thrown error counts only when it is exactly a timeout or an
 * abandoned-job message Sim writes. Any other error reads as a fixed reason that points to the run
 * log, and a cancelled job reads as cancelled. Other jobs' errors are returned as they are.
 */
export function readableJobError(
  job: Pick<Job, 'type' | 'status' | 'error' | 'errorWrittenBySim'>
): string | undefined {
  if (!WORKFLOW_JOB_TYPES.has(job.type)) return job.error
  if (job.status === 'cancelled') return 'Cancelled'
  if (job.status !== 'failed' && !job.error) return undefined
  const { error } = job
  if (
    error &&
    (job.errorWrittenBySim ?? (isTimeoutErrorMessage(error) || error === STALE_PENDING_JOB_ERROR))
  ) {
    return error
  }
  return job.type === 'resume-execution' ? RESUME_FAILED_REASON : RUN_FAILED_REASON
}
