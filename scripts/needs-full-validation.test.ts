import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const script = fileURLToPath(
  new URL('../.github/scripts/needs-full-validation.sh', import.meta.url)
)
const repository = 'example/project'
const sha = 'a'.repeat(40)
const before = 'c'.repeat(40)
const now = Date.parse('2026-01-02T12:00:00Z')

const source = {
  repository: { id: 23, full_name: repository },
  head_repository: { id: 23, full_name: repository },
}

type CheckOutcome = 'success' | 'failure' | 'skipped' | 'unreadable'

/** An earlier validation, `hours` before the push. Its id orders it, like GitHub's. */
function validation(hours: number, checks: CheckOutcome, overrides: Record<string, unknown> = {}) {
  const id = 100_000 - Math.round(hours * 1000)
  return {
    checks,
    run: {
      ...source,
      id,
      workflow_id: 11,
      check_suite_id: id,
      path: '.github/workflows/validation.yml',
      event: 'push',
      head_sha: 'b'.repeat(40),
      head_branch: 'staging',
      status: 'completed',
      conclusion: checks === 'failure' ? 'failure' : 'success',
      created_at: new Date(now - hours * 3_600_000).toISOString().replace('.000', ''),
      ...overrides,
    },
  }
}

const queueRun = {
  ...source,
  id: 201,
  path: '.github/workflows/ci.yml',
  event: 'merge_group',
  head_sha: sha,
  head_branch: `gh-readonly-queue/staging/pr-7-${before}`,
  conclusion: 'success',
}

interface DecisionOptions {
  ref?: string
  attempt?: number
  queue?: unknown
  queueStatus?: number
  validations?: ReturnType<typeof validation>[]
  listing?: unknown
  listStatus?: number
}

/** Runs the real decision with only `gh` and the clock replaced; returns what the workflow reads. */
function decide(options: DecisionOptions = {}) {
  const validations = options.validations ?? [validation(1, 'success')]
  const runs = validations.map(({ run }) => run)
  const temp = mkdtempSync(join(tmpdir(), 'needs-full-validation-'))
  const output = join(temp, 'output')
  try {
    const result = spawnSync(
      'bash',
      [
        '-c',
        `date() { printf '%s\\n' "$NOW"; }
         gh() {
           case "$2" in
             repos/example/project/actions/runs)
               printf '%s\\n' "$QUEUE_LIST"; return "$QUEUE_STATUS" ;;
             repos/example/project/actions/workflows/validation.yml/runs)
               printf '%s\\n' "$RUN_LIST"; return "$LIST_STATUS" ;;
             repos/example/project/check-suites/*/check-runs*)
               suite=\${2#*check-suites/}
               case "$(jq -r --arg id "\${suite%%/*}" '.[$id]' <<< "$CHECKS")" in
                 skipped) echo '{"total_count":0,"check_runs":[]}' ;;
                 success) echo '{"total_count":1,"check_runs":[{"name":"checks / ci","conclusion":"success","app":{"slug":"github-actions"}}]}' ;;
                 failure) echo '{"total_count":1,"check_runs":[{"name":"checks / ci","conclusion":"failure","app":{"slug":"github-actions"}}]}' ;;
                 *) return 1 ;;
               esac ;;
             *) return 97 ;;
           esac
         }
         source "$1"`,
        'decision-fixture',
        script,
      ],
      {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          NOW: String(now / 1000),
          GITHUB_REPOSITORY: repository,
          GITHUB_REPOSITORY_ID: '23',
          GITHUB_REF_NAME: options.ref ?? 'staging',
          GITHUB_SHA: sha,
          GITHUB_RUN_ID: '100001',
          GITHUB_RUN_ATTEMPT: String(options.attempt ?? 1),
          GITHUB_OUTPUT: output,
          PUSH_BEFORE: before,
          QUEUE_LIST: JSON.stringify(
            options.queue ?? { total_count: 1, workflow_runs: [queueRun] }
          ),
          QUEUE_STATUS: String(options.queueStatus ?? 0),
          RUN_LIST: JSON.stringify(
            options.listing ?? { total_count: runs.length, workflow_runs: runs }
          ),
          LIST_STATUS: String(options.listStatus ?? 0),
          CHECKS: JSON.stringify(
            Object.fromEntries(validations.map(({ run, checks }) => [run.check_suite_id, checks]))
          ),
        },
        timeout: 5_000,
      }
    )
    expect(result.status, result.stderr).toBe(0)
    return readFileSync(output, 'utf8').trim()
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

describe('skipping a repeated staging validation', () => {
  it('skips a single pull request its merge-queue run covers, after a recent full pass', () => {
    expect(decide()).toBe('full=false')
  })

  it('looks past validations that skipped their checks to the last full one', () => {
    const skipped = [validation(0.5, 'skipped'), validation(1, 'skipped')]
    expect(decide({ validations: [...skipped, validation(2, 'success')] })).toBe('full=false')
  })

  it('still skips beside a validation in progress: that run reports its own failure', () => {
    const running = validation(0.1, 'unreadable', { status: 'in_progress', conclusion: null })
    expect(decide({ validations: [running, validation(1, 'success')] })).toBe('full=false')
  })

  it.each<[string, DecisionOptions]>([
    [
      'main',
      {
        ref: 'main',
        queue: {
          total_count: 1,
          workflow_runs: [{ ...queueRun, head_branch: `gh-readonly-queue/main/pr-7-${before}` }],
        },
        validations: [validation(1, 'success', { head_branch: 'main' })],
      },
    ],
    ['a re-run, which would otherwise turn a failed run green', { attempt: 2 }],
    ['a direct push', { queue: { total_count: 0, workflow_runs: [] } }],
    [
      'a push landing several pull requests',
      {
        queue: {
          total_count: 1,
          workflow_runs: [
            { ...queueRun, head_branch: `gh-readonly-queue/staging/pr-7-${'d'.repeat(40)}` },
          ],
        },
      },
    ],
    [
      'a failed merge-queue run',
      { queue: { total_count: 1, workflow_runs: [{ ...queueRun, conclusion: 'failure' }] } },
    ],
    ['a failed merge-queue lookup', { queueStatus: 1 }],
    ['no earlier validation', { validations: [] }],
    ['only skipped validations', { validations: [validation(1, 'skipped')] }],
    ['a full pass older than four hours', { validations: [validation(4.1, 'success')] }],
    [
      'only a validation in progress',
      { validations: [validation(0.1, 'unreadable', { status: 'in_progress', conclusion: null })] },
    ],
    [
      'a full failure newer than the last pass',
      { validations: [validation(0.5, 'failure'), validation(1, 'success')] },
    ],
    [
      'a cancelled validation newer than the last pass',
      {
        validations: [
          validation(0.5, 'skipped', { conclusion: 'cancelled' }),
          validation(1, 'success'),
        ],
      },
    ],
    [
      'a failed validation someone is re-running',
      {
        validations: [
          validation(0.5, 'failure', { status: 'in_progress', conclusion: null, run_attempt: 2 }),
          validation(1, 'success'),
        ],
      },
    ],
    [
      'a validation whose checks cannot be read',
      { validations: [validation(0.5, 'unreadable'), validation(1, 'success')] },
    ],
    [
      'a pass on another branch',
      { validations: [validation(1, 'success', { head_branch: 'main' })] },
    ],
    [
      'a pass from another event',
      { validations: [validation(1, 'success', { event: 'schedule' })] },
    ],
    ['a failed run listing', { listStatus: 1 }],
    [
      'a truncated run listing',
      { listing: { total_count: 2, workflow_runs: [validation(1, 'success').run] } },
    ],
    ['a malformed run listing', { listing: { message: 'Server Error' } }],
  ])('runs everything for %s', (_name, options) => {
    expect(decide(options)).toBe('full=true')
  })
})
