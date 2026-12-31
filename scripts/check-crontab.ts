/**
 * Reads and checks `docker/crontab`, the one schedule of Sim's background jobs.
 *
 * The `simstudioai/cron` image runs that file under Docker Compose and the Helm chart alike, so
 * both deployments run the same jobs by construction. `sync-self-hosting-docs` renders the job
 * table of the background jobs page from it, which is why every job carries its name and
 * description:
 *
 *   # schedule-execution: Runs scheduled workflows
 *   0 * * * * curl -fsS -m 60 -o /dev/null -H "Authorization: Bearer $CRON_SECRET" "$SIM_URL/api/schedules/execute"
 *
 * curl's `-m` is the job's request timeout; without it a hung request would hold the job forever.
 * Dependency-free, so the docs generator can import it cheaply.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

/** One job of `docker/crontab`. */
export interface CronJob {
  name: string
  description: string
  schedule: string
  path: string
  requestTimeoutSeconds: number
}

/** A crontab environment line such as `SHELL=/bin/sh`; every other non-comment line is a job. */
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

const JOB_COMMENT = /^#\s*([a-z0-9][a-z0-9-]*):\s*(\S.*?)\s*$/

/**
 * Parses every job of a crontab, in file order. A job line without the `# <name>: <description>`
 * comment directly above it, a `$SIM_URL/api/...` target, or a positive `-m` timeout is an error, as is a
 * repeated name or path, so a malformed job fails here instead of shortening the docs table.
 */
export function parseCronJobs(crontab: string): CronJob[] {
  const jobs: CronJob[] = []
  const lines = crontab.split('\n').map((line) => line.trim())
  lines.forEach((line, index) => {
    if (!line || line.startsWith('#') || ENV_ASSIGNMENT.test(line)) return
    const comment = JOB_COMMENT.exec(lines[index - 1] ?? '')
    if (!comment) {
      throw new Error(
        `docker/crontab line has no "# <name>: <description>" comment above it:\n  ${line}`
      )
    }
    const path = line.match(/\$SIM_URL(\/api\/[^"']+)/)?.[1]
    if (!path) throw new Error(`docker/crontab line has no $SIM_URL/api/... target:\n  ${line}`)
    const timeout = line.match(/\s-m\s+(\d+)\s/)?.[1]
    if (!timeout || Number(timeout) === 0)
      throw new Error(`docker/crontab line has no curl -m <seconds> timeout above 0:\n  ${line}`)
    jobs.push({
      name: comment[1],
      description: comment[2],
      schedule: line.split(/\s+/).slice(0, 5).join(' '),
      path,
      requestTimeoutSeconds: Number(timeout),
    })
  })
  for (const field of ['name', 'path'] as const) {
    const seen = new Set<string>()
    for (const job of jobs) {
      if (seen.has(job[field])) {
        throw new Error(`docker/crontab lists the job ${field} ${job[field]} twice`)
      }
      seen.add(job[field])
    }
  }
  if (jobs.length === 0) throw new Error('parsed no jobs from docker/crontab')
  return jobs
}

function main(): void {
  try {
    const jobs = parseCronJobs(readFileSync(join(repoRoot, 'docker/crontab'), 'utf8'))
    console.log(`docker/crontab OK — ${jobs.length} jobs, each named, described and timed out.`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}

if (import.meta.main) main()
