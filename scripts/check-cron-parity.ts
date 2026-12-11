/**
 * Fails when the Docker Compose scheduler and the Helm CronJobs disagree.
 *
 * Both deployments must run the same background jobs on the same schedules, or
 * a feature silently works on one and not the other — the exact class of drift
 * that left Compose without a scheduler for as long as it did.
 *
 * Sources of truth:
 *   docker/crontab            — one line per job for Docker Compose
 *   helm/sim/values.yaml      — cronjobs.jobs.<name>.{path,schedule} for Kubernetes
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Parses `*​/5 * * * * curl ... "$SIM_URL/api/foo"` into its schedule and path. */
function parseCrontab(contents: string): Map<string, string> {
  const jobs = new Map<string, string>()
  for (const rawLine of contents.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || !line.includes('curl')) continue
    const schedule = line.split(/\s+/).slice(0, 5).join(' ')
    const pathMatch = line.match(/\$SIM_URL(\/api\/[^"']+)/)
    if (!pathMatch) {
      throw new Error(`docker/crontab line has no $SIM_URL/api/... target:\n  ${line}`)
    }
    jobs.set(pathMatch[1], schedule)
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
}

/**
 * Reads `cronjobs.jobs` from the chart's values.yaml; `sync-self-hosting-docs` renders the same
 * jobs into the docs.
 *
 * Deliberately dependency-free rather than using a YAML parser: this runs in the
 * chart-validation CI job, which otherwise installs nothing — and a full install
 * there drags in native modules that have no business building for a lint job.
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
    jobs.push(current as CronJob)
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
    const key = line.match(/^ {4}([a-zA-Z0-9]+):\s*$/)
    if (key) {
      finish()
      current = { key: key[1] }
      continue
    }
    const field = line.match(/^ {6}(name|schedule|path|description):\s*(.*?)\s*$/)
    if (field && current) current[field[1] as 'name'] = unquoteYamlScalar(field[2])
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

function main(): void {
  const crontab = parseCrontab(readFileSync(join(repoRoot, 'docker/crontab'), 'utf8'))
  const helm = new Map(
    parseCronJobs(readFileSync(join(repoRoot, 'helm/sim/values.yaml'), 'utf8')).map((job) => [
      job.path,
      job.schedule,
    ])
  )

  const errors: string[] = []

  for (const [path, schedule] of helm) {
    if (!crontab.has(path)) {
      errors.push(`${path} is a Helm CronJob but is missing from docker/crontab`)
    } else if (crontab.get(path) !== schedule) {
      errors.push(`${path} schedule differs — helm: "${schedule}", crontab: "${crontab.get(path)}"`)
    }
  }

  for (const path of crontab.keys()) {
    if (!helm.has(path)) {
      errors.push(`${path} is in docker/crontab but has no matching Helm CronJob`)
    }
  }

  if (errors.length > 0) {
    console.error('Scheduler parity check failed:\n')
    for (const error of errors) console.error(`  - ${error}`)
    console.error(
      '\nKeep docker/crontab and helm/sim/values.yaml cronjobs.jobs in sync so both deployments run the same jobs.'
    )
    process.exit(1)
  }

  console.log(`Scheduler parity OK — ${helm.size} jobs match across Docker Compose and Helm.`)
}

if (import.meta.main) main()
