import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const script = fileURLToPath(new URL('../.github/scripts/wait-for-e2e-build.sh', import.meta.url))

interface CheckRun {
  name: string
  status: string
  conclusion: string | null
}

const run = (status: string, conclusion: string | null = null, name = 'checks / build (e2e)') => ({
  name,
  status,
  conclusion,
})

/**
 * Runs the real script against a `gh` stub that applies the script's own jq filters: the run lookup
 * answers with check suite 42, and each poll's check-run lookups answer from the next listing (the
 * last one repeats), filtered by the requested `check_name`. The first `failingPolls` polls' API
 * calls fail; `sleep` only counts polls.
 */
function runWait(listings: CheckRun[][], failingPolls = 0) {
  return spawnSync(
    'bash',
    [
      '-c',
      `set -euo pipefail
       poll=0
       gh() {
         [ "$1" = api ] && [ "$3" = --jq ] || return 97
         if [ "$poll" -lt "$FAILING_POLLS" ]; then return 1; fi
         case "$2" in
           'repos/example/project/actions/runs/7')
             jq -r "$4" <<< '{"check_suite_id": 42}' ;;
           'repos/example/project/check-suites/42/check-runs?check_name=checks%20%2F%20build%20(e2e)&filter=latest&per_page=10')
             checks_for 'checks / build (e2e)' "$4" ;;
           'repos/example/project/check-suites/42/check-runs?check_name=build%20(e2e)&filter=latest&per_page=10')
             checks_for 'build (e2e)' "$4" ;;
           *) return 98 ;;
         esac
       }
       checks_for() {
         local count index
         count=$(jq 'length' <<< "$LISTINGS")
         index=$(( poll < count ? poll : count - 1 ))
         jq -r --arg name "$1" "{check_runs: [.[$index][] | select(.name == \\$name)]} | $2" <<< "$LISTINGS"
       }
       sleep() { poll=$((poll + 1)); }
       source "$1"`,
      'wait-for-e2e-build-fixture',
      script,
    ],
    {
      timeout: 5_000,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        GITHUB_REPOSITORY: 'example/project',
        GITHUB_RUN_ID: '7',
        LISTINGS: JSON.stringify(listings),
        FAILING_POLLS: String(failingPolls),
      },
    }
  )
}

describe('wait-for-e2e-build.sh', () => {
  it('returns once an in-progress build succeeds', () => {
    const result = runWait([
      [run('queued'), run('in_progress', null, 'checks / lint')],
      [run('in_progress')],
      [run('completed', 'success')],
    ])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('build (e2e) finished')
  })

  it('accepts the unprefixed check name of a directly dispatched checks run', () => {
    expect(runWait([[run('completed', 'success', 'build (e2e)')]]).status).toBe(0)
  })

  it.each(['failure', 'cancelled', 'skipped', 'timed_out'])(
    'fails when the build ends %s',
    (end) => {
      const result = runWait([[run('in_progress')], [run('completed', end)]])
      expect(result.status).toBe(1)
      expect(result.stdout).toContain(`finished with '${end}'`)
    }
  )

  it('waits for a build check run that has not been created yet', () => {
    expect(runWait([[], [], [run('completed', 'success')]]).status).toBe(0)
  })

  it('fails when the run never gets a build check run instead of waiting forever', () => {
    const result = runWait([[run('completed', 'success', 'checks / build')]])
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('found 0')
  })

  it('fails when two check runs claim the build name', () => {
    const result = runWait([
      [run('completed', 'success'), run('completed', 'success', 'build (e2e)')],
    ])
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('found 2')
  })

  it('rides out a few failed API calls', () => {
    const result = runWait([[run('completed', 'success')]], 3)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('trying again')
  })

  it('fails on an API that keeps failing rather than treating it as still building', () => {
    const result = runWait([[run('in_progress')]], 100)
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('build (e2e) finished')
  })
})
