import { describe, expect, it } from 'vitest'
import { concurrencyProblems } from './check-workflow-concurrency'

/** Wraps `inner` as a GitHub Actions expression. */
const expr = (inner: string) => `\${{ ${inner} }}`

const PR_GROUP = `ci-${expr('github.event.pull_request.number || github.ref')}`
const PR_ONLY_CANCEL = expr("github.event_name == 'pull_request'")

describe('concurrencyProblems', () => {
  it('refuses a ref-keyed group that let a late pull request run cancel the deploy push', () => {
    const problems = concurrencyProblems('ci.yml', {
      on: { push: {}, pull_request: {} },
      concurrency: { group: `ci-${expr('github.ref')}`, 'cancel-in-progress': PR_ONLY_CANCEL },
    })
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('github.event.pull_request.number')
  })

  it('refuses cancelling pushes, schedules and manual runs in progress', () => {
    const problems = concurrencyProblems('desktop-e2e.yml', {
      on: { pull_request: {}, push: {}, schedule: [] },
      concurrency: { group: PR_GROUP, 'cancel-in-progress': true },
    })
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('cancel-in-progress')
  })

  it("refuses a group that does not key on the PR number's value, or lacks a fallback after it", () => {
    for (const group of [
      'ci-github.event.pull_request.number',
      `ci-${expr('github.event.pull_request.number')}`,
      `ci-${expr('github.ref || github.event.pull_request.number')}`,
      `ci-${expr('github.ref || github.event.pull_request.number || github.run_id')}`,
      `ci-${expr("format('{0}-github.event.pull_request.number || x', github.ref)")}`,
      `ci-${expr("github.event.pull_request.number && 'pr' || github.ref")}`,
      `ci-${expr("!github.event.pull_request.number && 'push' || github.ref")}`,
      `ci-${expr('github.event.pull_request.number > 0 || github.ref')}`,
      `ci-${expr('github.event.pull_request.numbers || github.ref')}`,
      `ci-${expr('github.event.pull_request.number.id || github.ref')}`,
      `ci-${expr('inputs.github.event.pull_request.number || github.ref')}`,
      `ci-${expr('github.ref[github.event.pull_request.number] || github.ref')}`,
      `ci-${expr("format('pr-{0}', github.event.pull_request.number) && 'pr' || github.ref")}`,
      `ci-${expr('github.ref == github.event.pull_request.number || github.ref')}`,
    ]) {
      expect(
        concurrencyProblems('ci.yml', {
          on: ['push', 'pull_request'],
          concurrency: { group, 'cancel-in-progress': PR_ONLY_CANCEL },
        })
      ).toHaveLength(1)
    }
  })

  it('checks job-level groups of a workflow a pull request can trigger', () => {
    expect(
      concurrencyProblems('docs.yml', {
        on: 'pull_request',
        jobs: { publish: { concurrency: `docs-${expr('github.ref')}` } },
      })
    ).toHaveLength(1)
  })

  it('accepts PR-number groups that cancel only pull request runs, and ref groups without pull requests', () => {
    expect(
      concurrencyProblems('ci.yml', {
        on: ['push', 'pull_request', 'merge_group'],
        concurrency: { group: PR_GROUP, 'cancel-in-progress': PR_ONLY_CANCEL },
      })
    ).toEqual([])
    expect(
      concurrencyProblems('sandbox.yml', {
        on: ['push', 'pull_request'],
        concurrency: {
          group: expr(
            "github.event_name == 'pull_request' && format('sandbox-pr-{0}', github.event.pull_request.number) || github.ref"
          ),
          'cancel-in-progress': PR_ONLY_CANCEL,
        },
      })
    ).toEqual([])
    expect(
      concurrencyProblems('cache-cleanup.yml', {
        on: { pull_request: { types: ['closed'] } },
        concurrency: `cache-cleanup-${expr('github.event.pull_request.number')}`,
      })
    ).toEqual([])
    expect(
      concurrencyProblems('publish.yml', {
        on: { push: {} },
        concurrency: { group: `publish-${expr('github.ref')}`, 'cancel-in-progress': false },
      })
    ).toEqual([])
  })
})
