import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const script = fileURLToPath(
  new URL('../.github/scripts/reuse-app-image-candidate.sh', import.meta.url)
)
const repository = 'example/project'
const sha = 'a'.repeat(40)
const source = `registry.example/candidates:${sha}`
const target = `registry.example/app:${sha}`

function candidateRun(overrides: Record<string, unknown> = {}) {
  return {
    id: 301,
    path: '.github/workflows/app-image-candidate.yml',
    event: 'merge_group',
    head_sha: sha,
    head_branch: `gh-readonly-queue/staging/pr-7-${'c'.repeat(40)}`,
    repository: { id: 23, full_name: repository },
    head_repository: { id: 23, full_name: repository },
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  }
}

function listing(...runs: unknown[]) {
  return { total_count: runs.length, workflow_runs: runs }
}

interface ReuseOptions {
  /** Successive run listings; the last repeats. A string is returned verbatim. */
  listings?: unknown[]
  listStatus?: number
  candidateRepo?: string
  inspectStatus?: number
  createStatus?: number
}

/** Runs the real script with `gh`, `docker` and `sleep` replaced by fixtures. */
function runReuse(options: ReuseOptions = {}) {
  const listings = (options.listings ?? [listing(candidateRun())]).map((value) =>
    typeof value === 'string' ? value : JSON.stringify(value)
  )
  const output = join(mkdtempSync(join(tmpdir(), 'reuse-candidate-')), 'output')
  const result = spawnSync(
    'bash',
    [
      '-c',
      `set -euo pipefail
       : > "$GITHUB_OUTPUT"
       polls=0
       gh() {
         printf 'LIST\\n' >&2
         if [ "$LIST_STATUS" -ne 0 ]; then return "$LIST_STATUS"; fi
         local name="LIST_$polls"
         if [ -z "\${!name+x}" ]; then name="LIST_LAST"; fi
         printf '%s\\n' "\${!name}"
       }
       docker() {
         printf 'DOCKER %s\\n' "$*"
         case "$3" in
           inspect) return "$INSPECT_STATUS" ;;
           create) return "$CREATE_STATUS" ;;
           *) return 98 ;;
         esac
       }
       sleep() {
         polls=$((polls + 1))
         SECONDS=$((SECONDS + $1))
       }
       source "$1"`,
      'reuse-candidate-fixture',
      script,
    ],
    {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        GITHUB_REPOSITORY: repository,
        GITHUB_REPOSITORY_ID: '23',
        GITHUB_SHA: sha,
        GITHUB_OUTPUT: output,
        REGISTRY: 'registry.example',
        APP_REPO: 'app',
        CANDIDATE_REPO: options.candidateRepo ?? 'candidates',
        WAIT_SECONDS: '60',
        POLL_SECONDS: '15',
        LIST_STATUS: String(options.listStatus ?? 0),
        INSPECT_STATUS: String(options.inspectStatus ?? 1),
        CREATE_STATUS: String(options.createStatus ?? 0),
        LIST_LAST: listings[listings.length - 1],
        ...Object.fromEntries(listings.map((value, index) => [`LIST_${index}`, value])),
      },
      timeout: 3_000,
    }
  )
  return { ...result, output: readFileSync(output, 'utf8') }
}

const copy = `DOCKER buildx imagetools create --tag ${target} ${source}`

describe('reuse-app-image-candidate.sh', () => {
  it("copies the commit's successful merge-queue image into the app repository", () => {
    const result = runReuse()
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(copy)
    expect(result.output).toBe('reused=true\n')
  })

  it('waits for a candidate run still in progress, then copies its image', () => {
    const running = candidateRun({ status: 'in_progress', conclusion: null })
    const result = runReuse({
      listings: [listing(running), listing(running), listing(candidateRun())],
    })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr.match(/LIST/g)).toHaveLength(3)
    expect(result.stdout).toContain(copy)
    expect(result.output).toBe('reused=true\n')
  })

  it('builds when the candidate run is still running at the deadline', () => {
    const running = candidateRun({ status: 'in_progress', conclusion: null })
    const result = runReuse({ listings: [listing(running)] })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).not.toContain('DOCKER')
    expect(result.output).toBe('reused=false\n')
  })

  it('copies when one attempt failed and another for the same commit succeeded', () => {
    const result = runReuse({
      listings: [listing(candidateRun({ id: 300, conclusion: 'failure' }), candidateRun())],
    })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(copy)
    expect(result.output).toBe('reused=true\n')
  })

  it('keeps an earlier copy instead of copying over an immutable tag on a re-run', () => {
    const result = runReuse({ inspectStatus: 0 })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).not.toContain('imagetools create')
    expect(result.output).toBe('reused=true\n')
  })

  it('fails the job when a built candidate cannot be copied', () => {
    const result = runReuse({ createStatus: 1 })
    expect(result.status).not.toBe(0)
    expect(result.output).toBe('')
  })

  it('builds without listing runs when no candidate repository is configured', () => {
    const result = runReuse({ candidateRepo: '' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).not.toContain('LIST')
    expect(result.output).toBe('reused=false\n')
  })

  it.each([
    ['a failed run', { conclusion: 'failure' }],
    ['a cancelled run', { conclusion: 'cancelled' }],
    ['another commit', { head_sha: 'b'.repeat(40) }],
    ['another workflow', { path: '.github/workflows/ci.yml' }],
    ['another event', { event: 'push' }],
    ['the main queue', { head_branch: `gh-readonly-queue/main/pr-7-${'c'.repeat(40)}` }],
    ['a branch push', { head_branch: 'staging' }],
    [
      'a suffixed queue branch',
      { head_branch: `gh-readonly-queue/staging/pr-7-${'c'.repeat(40)}-x` },
    ],
    ['a missing branch', { head_branch: null }],
    ['another repository name', { repository: { id: 23, full_name: 'other/project' } }],
    ['another repository ID', { repository: { id: 24, full_name: repository } }],
    ['another source repository name', { head_repository: { id: 23, full_name: 'other/project' } }],
    ['another source repository ID', { head_repository: { id: 24, full_name: repository } }],
    ['a missing source repository', { head_repository: null }],
  ])('builds instead of copying for %s', (_name, overrides) => {
    const result = runReuse({ listings: [listing(candidateRun(overrides))] })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr.match(/LIST/g)).toHaveLength(1)
    expect(result.stdout).not.toContain('DOCKER')
    expect(result.output).toBe('reused=false\n')
  })

  it.each([
    ['a failed listing', { listStatus: 45 }],
    ['an unparseable listing', { listings: ['{not json'] }],
    ['a truncated listing', { listings: [{ total_count: 2, workflow_runs: [candidateRun()] }] }],
    ['no candidate run', { listings: [listing()] }],
  ])('builds after %s', (_name, options) => {
    const result = runReuse(options)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr.match(/LIST/g)).toHaveLength(1)
    expect(result.stdout).not.toContain('DOCKER')
    expect(result.output).toBe('reused=false\n')
  })
})
