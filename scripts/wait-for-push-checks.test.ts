import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const script = fileURLToPath(new URL('../.github/scripts/wait-for-push-checks.sh', import.meta.url))
const repository = 'example/project'
const sha = 'a'.repeat(40)
const before = 'c'.repeat(40)

function validation(overrides: Record<string, unknown> = {}) {
  return {
    id: 101,
    workflow_id: 11,
    check_suite_id: 77,
    path: '.github/workflows/validation.yml',
    event: 'push',
    head_sha: sha,
    head_branch: 'staging',
    repository: { id: 23, full_name: repository },
    head_repository: { id: 23, full_name: repository },
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  }
}

function queueRun(overrides: Record<string, unknown> = {}) {
  return validation({
    id: 201,
    workflow_id: 12,
    path: '.github/workflows/ci.yml',
    event: 'merge_group',
    head_branch: `gh-readonly-queue/staging/pr-7-${before}`,
    ...overrides,
  })
}

/** The run's checks named `checks / ci`: none when validation skipped its checks. */
function ciChecks(...conclusions: (string | null)[]) {
  return {
    total_count: conclusions.length,
    check_runs: conclusions.map((conclusion) => ({
      name: 'checks / ci',
      conclusion,
      app: { slug: 'github-actions' },
    })),
  }
}

interface GateOptions {
  ref?: string
  pushBefore?: string
  queue?: unknown
  queueStatus?: number
  /** Queue listing from the second poll on, for a run the first look missed. */
  laterQueue?: unknown
  checks?: unknown
  checksStatus?: number
  /** The status from the second poll on, for a request that recovers. */
  laterChecksStatus?: number
  listings?: unknown[]
  terminal?: unknown
  listStatus?: number
  terminalStatus?: number
  watchStatus?: number
}

/** Executes the real admission shell and jq against independent CLI response fixtures. */
function runGate(options: GateOptions = {}) {
  const initial = options.listings ?? [{ total_count: 1, workflow_runs: [validation()] }]
  const fixtures = initial.map((value) => JSON.stringify(value))
  return spawnSync(
    'bash',
    [
      '-c',
      `set -euo pipefail
       poll=0
       gh() {
         if [ "$1" = run ] && [ "$2" = watch ]; then
           printf 'WATCH %s\\n' "$3"
           return "$WATCH_STATUS"
         fi
         if [ "$1" = api ] && printf '%s\\n' "$@" | grep -qx 'event=merge_group'; then
           if [ "$QUEUE_STATUS" -ne 0 ]; then return "$QUEUE_STATUS"; fi
           if [ "$poll" -eq 0 ]; then printf '%s\\n' "$QUEUE_LIST";
           else printf '%s\\n' "$LATER_QUEUE_LIST"; fi
           return 0
         fi
         case "$2" in
           repos/example/project/actions/runs)
             if [ "$LIST_STATUS" -ne 0 ]; then return "$LIST_STATUS"; fi
             if [ "$poll" -eq 0 ]; then printf '%s\\n' "$FIRST_LIST";
             elif [ "$poll" -eq 1 ]; then printf '%s\\n' "$NEXT_LIST";
             else printf '%s\\n' "$LATER_LIST"; fi
             ;;
           repos/example/project/actions/runs/101)
             if [ "$TERMINAL_STATUS" -ne 0 ]; then return "$TERMINAL_STATUS"; fi
             printf '%s\\n' "$TERMINAL_RESPONSE"
             ;;
           repos/example/project/check-suites/77/check-runs*)
             if [ "$poll" -gt 0 ]; then CHECKS_STATUS=$LATER_CHECKS_STATUS; fi
             if [ "$CHECKS_STATUS" -ne 0 ]; then return "$CHECKS_STATUS"; fi
             printf '%s\\n' "$CHECKS_RESPONSE"
             ;;
           *) return 97 ;;
         esac
       }
       sleep() {
         poll=$((poll + 1))
         if [ "$poll" -gt 1 ]; then SECONDS=$((SECONDS + 121)); fi
       }
       source "$1"`,
      'push-validation-fixture',
      script,
    ],
    {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        GITHUB_REPOSITORY: repository,
        GITHUB_REPOSITORY_ID: '23',
        GITHUB_REF_NAME: options.ref ?? 'staging',
        GITHUB_SHA: sha,
        PUSH_BEFORE: options.pushBefore ?? before,
        QUEUE_LIST:
          typeof options.queue === 'string'
            ? options.queue
            : JSON.stringify(options.queue ?? { total_count: 0, workflow_runs: [] }),
        LATER_QUEUE_LIST: JSON.stringify(
          options.laterQueue ?? options.queue ?? { total_count: 0, workflow_runs: [] }
        ),
        CHECKS_RESPONSE: JSON.stringify(options.checks ?? ciChecks('success')),
        CHECKS_STATUS: String(options.checksStatus ?? 0),
        LATER_CHECKS_STATUS: String(options.laterChecksStatus ?? options.checksStatus ?? 0),
        QUEUE_STATUS: String(options.queueStatus ?? 0),
        FIRST_LIST: fixtures[0],
        NEXT_LIST: fixtures[1] ?? fixtures[0],
        LATER_LIST: fixtures[2] ?? fixtures[1] ?? fixtures[0],
        TERMINAL_RESPONSE: JSON.stringify(options.terminal ?? validation()),
        LIST_STATUS: String(options.listStatus ?? 0),
        TERMINAL_STATUS: String(options.terminalStatus ?? 0),
        WATCH_STATUS: String(options.watchStatus ?? 0),
      },
      timeout: 3_000,
    }
  )
}

const unrelatedRuns = [
  ['another workflow', { path: '.github/workflows/ci.yml' }],
  ['a manual run', { event: 'workflow_dispatch' }],
  ['another commit', { head_sha: 'b'.repeat(40) }],
  ['another branch', { head_branch: 'main' }],
  ['another repository name', { repository: { id: 23, full_name: 'other/project' } }],
  ['another repository ID', { repository: { id: 24, full_name: repository } }],
  ['another source repository name', { head_repository: { id: 23, full_name: 'other/project' } }],
  ['another source repository ID', { head_repository: { id: 24, full_name: repository } }],
  ['missing source repository', { head_repository: null }],
  ['missing workflow path', { path: undefined }],
  ['a string run ID', { id: '101' }],
  ['a nonpositive run ID', { id: 0 }],
  ['a fractional run ID', { id: 101.5 }],
  ['a string workflow ID', { workflow_id: '11' }],
  ['a nonpositive workflow ID', { workflow_id: 0 }],
  ['a fractional workflow ID', { workflow_id: 11.5 }],
] as const

describe('independent push-validation admission', () => {
  it('admits the matching trusted successful validation', () => {
    const result = runGate()
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`Push validation 101 passed for ${sha}.`)
  })

  it('waits for the matching run to register without admitting another workflow', () => {
    const result = runGate({
      listings: [
        { total_count: 1, workflow_runs: [validation({ path: '.github/workflows/ci.yml' })] },
        {
          total_count: 1,
          workflow_runs: [validation({ status: 'in_progress', conclusion: null })],
        },
      ],
    })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('WATCH 101')
  })

  it('keeps waiting past two minutes for a run GitHub lists late', () => {
    const none = { total_count: 0, workflow_runs: [] }
    const result = runGate({
      listings: [none, none, { total_count: 1, workflow_runs: [validation()] }],
    })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('WATCH 101')
  })

  it.each([
    ['a truncated listing', { total_count: 2, workflow_runs: [validation()] }],
    ['a missing count', { workflow_runs: [validation()] }],
    ['malformed runs', { total_count: 1, workflow_runs: null }],
  ])('polls again past %s and admits from the next complete one', (_name, listing) => {
    const result = runGate({
      listings: [listing, { total_count: 1, workflow_runs: [validation()] }],
    })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('WATCH 101')
  })

  it('selects the validation among unrelated runs for the same commit', () => {
    const result = runGate({
      listings: [
        {
          total_count: 2,
          workflow_runs: [validation({ id: 102, path: '.github/workflows/ci.yml' }), validation()],
        },
      ],
    })
    expect(result.status, result.stderr).toBe(0)
  })

  it.each(unrelatedRuns)('denies admission based on %s', (_name, overrides) => {
    const result = runGate({
      listings: [{ total_count: 1, workflow_runs: [validation(overrides)] }],
    })
    expect(result.status).not.toBe(0)
    expect(result.stdout).not.toContain('WATCH')
    expect(result.stderr).toContain('No trusted push validation')
  })

  it.each([
    ['no registered run', { total_count: 0, workflow_runs: [] }],
    [
      'an ambiguous run',
      { total_count: 2, workflow_runs: [validation(), validation({ id: 102 })] },
    ],
    ['a truncated listing', { total_count: 2, workflow_runs: [validation()] }],
    ['a missing count', { workflow_runs: [validation()] }],
    ['malformed runs', { total_count: 1, workflow_runs: null }],
  ])('denies admission with %s', (_name, listing) => {
    const result = runGate({ listings: [listing] })
    expect(result.status).not.toBe(0)
    expect(result.stdout).not.toContain('WATCH')
  })

  it('propagates a listing API failure', () => {
    const result = runGate({ listStatus: 42 })
    expect(result.status).toBe(42)
    expect(result.stdout).not.toContain('WATCH')
  })

  it('propagates the official watcher failure', () => {
    const result = runGate({ watchStatus: 43 })
    expect(result.status).toBe(43)
    expect(result.stdout).not.toContain('passed for')
  })

  it('propagates a terminal API failure', () => {
    const result = runGate({ terminalStatus: 44 })
    expect(result.status).toBe(44)
    expect(result.stdout).not.toContain('passed for')
  })

  it.each(['failure', 'cancelled', 'skipped', 'neutral', 'timed_out', null])(
    'rejects a terminal conclusion of %s even if the watcher exits successfully',
    (conclusion) => {
      const result = runGate({ terminal: validation({ conclusion }) })
      expect(result.status).not.toBe(0)
      expect(result.stdout).not.toContain('passed for')
    }
  )

  it.each([
    ['a run still in progress', { status: 'in_progress' }],
    ['a replaced run', { id: 102 }],
    ['a replaced workflow', { workflow_id: 12 }],
    ...unrelatedRuns,
  ])('revalidates terminal provenance against %s', (_name, overrides) => {
    const result = runGate({ terminal: validation(overrides) })
    expect(result.status).not.toBe(0)
    expect(result.stdout).not.toContain('passed for')
  })

  it('never admits a successful validation that skipped its checks', () => {
    const result = runGate({ checks: ciChecks() })
    expect(result.status).not.toBe(0)
    expect(result.stdout).not.toContain('passed for')
    expect(result.stderr).toMatch(/skipped its checks .* Re-run this job/)
  })

  it('admits a skipped validation once the merge-queue run it relied on is listed', () => {
    const result = runGate({
      checks: ciChecks(),
      laterQueue: { total_count: 1, workflow_runs: [queueRun()] },
    })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`Merge queue run 201 passed for ${sha}.`)
    expect(result.stdout).not.toContain('Push validation 101 passed')
  })

  it('keeps denying a skipped validation when the late merge-queue run belongs to a group', () => {
    const run = queueRun({ head_branch: `gh-readonly-queue/staging/pr-7-${'d'.repeat(40)}` })
    const result = runGate({
      checks: ciChecks(),
      laterQueue: { total_count: 1, workflow_runs: [run] },
    })
    expect(result.status).not.toBe(0)
  })

  it.each([
    ['failed checks', ciChecks('failure')],
    ['unfinished checks', ciChecks(null)],
    ['two checks of that name', ciChecks('success', 'success')],
    ['a truncated listing', { ...ciChecks('success'), total_count: 2 }],
    ['a malformed listing', { total_count: 0, check_runs: null }],
    [
      'a check another app reported',
      {
        total_count: 1,
        check_runs: [{ name: 'checks / ci', conclusion: 'success', app: { slug: 'other' } }],
      },
    ],
  ])('denies a successful validation with %s', (_name, checks) => {
    const result = runGate({ checks })
    expect(result.status).not.toBe(0)
    expect(result.stdout).not.toContain('passed for')
  })

  it('admits a passed validation when reading its checks fails once', () => {
    const result = runGate({ checksStatus: 1, laterChecksStatus: 0 })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`Push validation 101 passed for ${sha}.`)
  })

  it('denies admission when the checks can never be read', () => {
    const result = runGate({ checksStatus: 45 })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Could not read whether push validation 101 ran its checks')
    expect(result.stdout).not.toContain('passed for')
  })

  it("admits the exact commit's passed staging merge-queue run without waiting for validation", () => {
    const none = { total_count: 0, workflow_runs: [] }
    const result = runGate({
      queue: { total_count: 1, workflow_runs: [queueRun()] },
      listings: [none],
    })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`Merge queue run 201 passed for ${sha}.`)
    expect(result.stdout).not.toContain('WATCH')
  })

  it.each([
    ['a failed run', { conclusion: 'failure' }],
    ['a cancelled run', { conclusion: 'cancelled' }],
    ['a run still in progress', { status: 'in_progress', conclusion: null }],
    ['another commit', { head_sha: 'b'.repeat(40) }],
    ['the main queue', { head_branch: `gh-readonly-queue/main/pr-7-${before}` }],
    [
      'a group entry queued behind another pull request',
      { head_branch: `gh-readonly-queue/staging/pr-7-${'d'.repeat(40)}` },
    ],
    ['a suffixed branch', { head_branch: `gh-readonly-queue/staging/pr-7-${before}-x` }],
    ['a branch push', { head_branch: 'staging' }],
    ['a missing branch', { head_branch: null }],
    ['another workflow', { path: '.github/workflows/validation.yml' }],
    ['another event', { event: 'push' }],
    ['another repository name', { repository: { id: 23, full_name: 'other/project' } }],
    ['another repository ID', { repository: { id: 24, full_name: repository } }],
    ['another source repository name', { head_repository: { id: 23, full_name: 'other/project' } }],
    ['another source repository ID', { head_repository: { id: 24, full_name: repository } }],
    ['missing source repository', { head_repository: null }],
    ['a string run ID', { id: '201' }],
    ['a fractional run ID', { id: 201.5 }],
  ])('falls back to validation for a merge-queue run with %s', (_name, overrides) => {
    const result = runGate({ queue: { total_count: 1, workflow_runs: [queueRun(overrides)] } })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('WATCH 101')
    expect(result.stdout).not.toContain('Merge queue run')
  })

  it('falls back to validation when the merge-queue listing is truncated', () => {
    const result = runGate({ queue: { total_count: 2, workflow_runs: [queueRun()] } })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('WATCH 101')
  })

  it("admits a main release's passed single-entry merge-queue run without waiting for validation", () => {
    const result = runGate({
      ref: 'main',
      queue: {
        total_count: 1,
        workflow_runs: [queueRun({ head_branch: `gh-readonly-queue/main/pr-7-${before}` })],
      },
      listings: [{ total_count: 0, workflow_runs: [] }],
    })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`Merge queue run 201 passed for ${sha}.`)
    expect(result.stdout).not.toContain('WATCH')
  })

  it.each([
    ['the staging queue', `gh-readonly-queue/staging/pr-7-${before}`],
    [
      'a group entry queued behind another pull request',
      `gh-readonly-queue/main/pr-7-${'d'.repeat(40)}`,
    ],
    ['a branch push', 'main'],
  ])(
    'makes a main release wait for validation when its merge-queue run is from %s',
    (_name, branch) => {
      const run = validation({ head_branch: 'main' })
      const result = runGate({
        ref: 'main',
        queue: { total_count: 1, workflow_runs: [queueRun({ head_branch: branch })] },
        listings: [{ total_count: 1, workflow_runs: [run] }],
        terminal: run,
      })
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('WATCH 101')
      expect(result.stdout).not.toContain('Merge queue run')
    }
  )

  it('makes a push to another branch wait for validation even with a passed merge-queue run', () => {
    const run = validation({ head_branch: 'dev' })
    const result = runGate({
      ref: 'dev',
      queue: {
        total_count: 1,
        workflow_runs: [queueRun({ head_branch: `gh-readonly-queue/dev/pr-7-${before}` })],
      },
      listings: [{ total_count: 1, workflow_runs: [run] }],
      terminal: run,
    })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('WATCH 101')
    expect(result.stdout).not.toContain('Merge queue run')
  })

  it.each([
    ['a failed merge-queue listing', { queueStatus: 45 }],
    ['an unparseable merge-queue listing', { queue: '{not json' }],
    ['no pre-push commit', { pushBefore: '' }],
    ['a malformed pre-push commit', { pushBefore: 'c'.repeat(39) }],
    ['a pattern instead of a pre-push commit', { pushBefore: '.*' }],
  ])('falls back to validation with %s', (_name, options) => {
    const result = runGate({
      ...options,
      queue: options.queue ?? { total_count: 1, workflow_runs: [queueRun()] },
    })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('WATCH 101')
    expect(result.stdout).not.toContain('Merge queue run')
  })
})
