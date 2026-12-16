/**
 * Fails when the Docker Compose scheduler and the Helm CronJobs disagree.
 *
 * Both deployments must run the same background jobs on the same schedules, with
 * the same request timeout, or a feature silently works on one and not the other.
 * A shorter timeout cuts a long job off mid-run on one deployment only.
 *
 * Sources of truth:
 *   docker/crontab            — one line per job for Docker Compose (curl -m is the timeout)
 *   helm/sim/values.yaml      — cronjobs.jobs.<name>.{path,schedule,requestTimeoutSeconds}
 *                               for Kubernetes
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

/** The request timeout the chart's CronJob template uses when a job sets none. */
const HELM_DEFAULT_REQUEST_TIMEOUT_SECONDS = 60

/** One docker/crontab job: its schedule and curl's `-m` request timeout. */
interface CrontabJob {
  schedule: string
  requestTimeoutSeconds: number
}

/** Parses `*​/5 * * * * curl -m 60 ... "$SIM_URL/api/foo"` into a map from path to its job. */
export function parseCrontab(contents: string): Map<string, CrontabJob> {
  const jobs = new Map<string, CrontabJob>()
  for (const rawLine of contents.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || !line.includes('curl')) continue
    const schedule = line.split(/\s+/).slice(0, 5).join(' ')
    const pathMatch = line.match(/\$SIM_URL(\/api\/[^"']+)/)
    if (!pathMatch) {
      throw new Error(`docker/crontab line has no $SIM_URL/api/... target:\n  ${line}`)
    }
    const timeoutMatch = line.match(/\s-m\s+(\d+)\s/)
    if (!timeoutMatch) {
      throw new Error(`docker/crontab line has no curl -m <seconds> timeout:\n  ${line}`)
    }
    jobs.set(pathMatch[1], { schedule, requestTimeoutSeconds: Number(timeoutMatch[1]) })
  }
  return jobs
}

/** One `cronjobs.jobs.<key>` entry of the chart's values.yaml. */
export interface CronJob {
  key: string
  name: string
  schedule: string
  path: string
  description: string
  /** `requestTimeoutSeconds`, or the template's 60-second default when unset. */
  requestTimeoutSeconds: number
}

/**
 * Reads `cronjobs.jobs` from the chart's values.yaml; `sync-self-hosting-docs` renders the same
 * jobs into the docs.
 *
 * Dependency-free rather than using a YAML parser, so the docs generator can import it cheaply.
 * The block has a fixed shape, and a job missing any field, or an empty result,
 * is an error, so a structural change fails loudly instead of silently passing.
 */
export function parseCronJobs(valuesYaml: string): CronJob[] {
  const lines = valuesYaml.split('\n')
  const start = lines.findIndex((line) => line.startsWith('cronjobs:'))
  if (start === -1) throw new Error('values.yaml has no top-level `cronjobs:` block')

  const jobs: CronJob[] = []
  let inJobs = false
  let current: Partial<CronJob> | null = null
  const finish = () => {
    if (!current) return
    for (const field of ['name', 'schedule', 'path', 'description'] as const) {
      if (!current[field]) throw new Error(`cronjobs.jobs.${current.key} has no ${field}`)
    }
    jobs.push({
      ...current,
      requestTimeoutSeconds: current.requestTimeoutSeconds ?? HELM_DEFAULT_REQUEST_TIMEOUT_SECONDS,
    } as CronJob)
    current = null
  }

  for (const line of lines.slice(start + 1)) {
    if (/^[a-zA-Z]/.test(line)) break
    if (/^ {2}jobs:\s*$/.test(line)) {
      inJobs = true
      continue
    }
    if (/^ {2}[a-zA-Z]/.test(line)) {
      finish()
      inJobs = false
      continue
    }
    if (!inJobs) continue
    const key = line.match(/^ {4}([a-zA-Z0-9_-]+):\s*$/)
    if (key) {
      finish()
      current = { key: key[1] }
      continue
    }
    const field = line.match(/^ {6}(name|schedule|path|description):\s*(.*?)\s*$/)
    if (field && current) current[field[1] as 'name'] = unquoteYamlScalar(field[2])
    const timeout = line.match(/^ {6}requestTimeoutSeconds:\s*(.*?)\s*$/)
    if (timeout && current) {
      const raw = unquoteYamlScalar(timeout[1])
      if (raw === '' || raw === 'null' || raw === '~') continue
      if (!/^\d+$/.test(raw)) {
        throw new Error(
          `cronjobs.jobs.${current.key}.requestTimeoutSeconds is not a whole number of seconds: ${raw}`
        )
      }
      // The template's `default 60` treats 0 as unset too.
      if (Number(raw) > 0) current.requestTimeoutSeconds = Number(raw)
    }
  }
  finish()
  if (jobs.length === 0) throw new Error('parsed no jobs from cronjobs.jobs')
  return jobs
}

/** A plain, double-quoted, or single-quoted YAML scalar as its string value. */
function unquoteYamlScalar(raw: string): string {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    return raw.slice(1, -1).replace(/\\"/g, '"')
  }
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1).replace(/''/g, "'")
  }
  return raw
}

/** Every way the Compose crontab and the Helm CronJobs disagree, or none. */
export function findParityErrors(
  crontab: ReadonlyMap<string, CrontabJob>,
  helmJobs: readonly CronJob[]
): string[] {
  const helm = new Map(helmJobs.map((job) => [job.path, job]))
  const errors: string[] = []

  for (const [path, job] of helm) {
    const compose = crontab.get(path)
    if (!compose) {
      errors.push(`${path} is a Helm CronJob but is missing from docker/crontab`)
      continue
    }
    if (compose.schedule !== job.schedule) {
      errors.push(
        `${path} schedule differs — helm: "${job.schedule}", crontab: "${compose.schedule}"`
      )
    }
    if (compose.requestTimeoutSeconds !== job.requestTimeoutSeconds) {
      errors.push(
        `${path} request timeout differs — helm: ${job.requestTimeoutSeconds}s, crontab: ${compose.requestTimeoutSeconds}s`
      )
    }
  }

  for (const path of crontab.keys()) {
    if (!helm.has(path)) {
      errors.push(`${path} is in docker/crontab but has no matching Helm CronJob`)
    }
  }

  return errors
}

function main(): void {
  const crontab = parseCrontab(readFileSync(join(repoRoot, 'docker/crontab'), 'utf8'))
  const helmJobs = parseCronJobs(readFileSync(join(repoRoot, 'helm/sim/values.yaml'), 'utf8'))
  const errors = findParityErrors(crontab, helmJobs)

  if (errors.length > 0) {
    console.error('Scheduler parity check failed:\n')
    for (const error of errors) console.error(`  - ${error}`)
    console.error(
      '\nKeep docker/crontab and helm/sim/values.yaml cronjobs.jobs in sync so both deployments run the same jobs.'
    )
    process.exit(1)
  }

  console.log(`Scheduler parity OK — ${helmJobs.length} jobs match across Docker Compose and Helm.`)
}

if (import.meta.main) main()
