#!/usr/bin/env bun
/**
 * Keeps one run from cancelling or displacing another through a shared concurrency group.
 *
 * A pull request run for a push to the PR's head branch can start after the PR merged, and then
 * has the base branch's `github.ref`. Grouped by ref, such a run joined the `main` push run's group
 * and cancelled it: that run was the production deploy. So in every workflow a pull request can
 * trigger, each `concurrency` group uses the value of `github.event.pull_request.number`,
 * and when the workflow has other events too, falls back (`||`) to another value after it: a
 * fallback written first, such as `github.ref`, is always set and would win. And in every
 * workflow, `cancel-in-progress` is off or true only for pull request runs, so a push, schedule
 * or manual run is never cut off mid-run. (GitHub still replaces a group's pending run with a
 * newer one; that newer run covers a later commit.)
 *
 * Reusable workflows (`on: workflow_call`) take their caller's event, so a job-level group there
 * is checked only for the cancel rule.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Not `import.meta.dir`: the test imports this module under Vitest on Node, where it is undefined.
const WORKFLOWS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '.github',
  'workflows'
)
const PR_EVENTS = ['pull_request', 'pull_request_target']
const PR_NUMBER = 'github.event.pull_request.number'
// The number itself: `numbers` or `number.id` reads as null, and every PR would fall back.
const PR_NUMBER_READS = /(?<![\w.-])github\.event\.pull_request\.number(?![\w.[-])/g
const PR_ONLY_CANCEL = `\${{ github.event_name == 'pull_request' }}`

/** The parts of a GitHub Actions workflow file this check reads. */
export interface Workflow {
  on?: string | string[] | Record<string, unknown>
  concurrency?: Concurrency
  jobs?: Record<string, { concurrency?: Concurrency }>
}

type Concurrency = string | { group?: string; 'cancel-in-progress'?: boolean | string }

function triggers(on: Workflow['on']): string[] {
  if (typeof on === 'string') return [on]
  if (Array.isArray(on)) return on
  return Object.keys(on ?? {})
}

function isPullRequestTriggered(workflow: Workflow): boolean {
  return triggers(workflow.on).some((event) => PR_EVENTS.includes(event))
}

/**
 * Whether a `${{ }}` expression in the group uses the PR number's value, with a `||` fallback
 * after it when the workflow also runs for other events (without one, those runs all share a
 * group). An operand of `&&`, `!` or a comparison only picks a branch, so it does not count.
 */
function groupSeparatesPullRequests(group: string, needsFallback: boolean): boolean {
  return [...group.matchAll(/\$\{\{([\s\S]*?)\}\}/g)].some(([, expression]) => {
    // Blank out string literals (`''` escapes a quote) so only evaluated text counts.
    const code = expression.replace(/'(?:''|[^'])*'/g, (literal) => ' '.repeat(literal.length))
    return [...code.matchAll(PR_NUMBER_READS)].some(({ index }) => {
      const before = code.slice(0, index)
      const after = code.slice(index + PR_NUMBER.length)
      const onlyTested = /[!=<>]\s*$/.test(before) || /^\s*(&&|[!=<>])/.test(after)
      if (before.includes('||') || onlyTested) return false
      return !needsFallback || after.includes('||')
    })
  })
}

/** Lists what is wrong with each `concurrency` block of one workflow; empty when it is sound. */
export function concurrencyProblems(file: string, workflow: Workflow): string[] {
  const prTriggered = isPullRequestTriggered(workflow)
  const otherTriggers = triggers(workflow.on).some((event) => !PR_EVENTS.includes(event))
  const blocks: Array<[string, Concurrency]> = []
  if (workflow.concurrency) blocks.push(['workflow', workflow.concurrency])
  for (const [name, job] of Object.entries(workflow.jobs ?? {})) {
    if (job.concurrency) blocks.push([`job ${name}`, job.concurrency])
  }
  const problems: string[] = []
  for (const [where, concurrency] of blocks) {
    const { group = '', 'cancel-in-progress': cancel = false } =
      typeof concurrency === 'string' ? { group: concurrency } : concurrency
    if (prTriggered && !groupSeparatesPullRequests(group, otherTriggers)) {
      problems.push(
        `${file} (${where}): the group must use the value of ${PR_NUMBER}${otherTriggers ? ', with a || fallback after it for other events,' : ''} so a pull request run never shares a group with a push, schedule or manual run`
      )
    }
    if (cancel !== false && cancel !== PR_ONLY_CANCEL) {
      problems.push(
        `${file} (${where}): cancel-in-progress must be false or ${PR_ONLY_CANCEL}, so only a superseded pull request run is ever cancelled`
      )
    }
  }
  return problems
}

function main(): void {
  const files = readdirSync(WORKFLOWS_DIR).filter((file) => /\.ya?ml$/.test(file))
  const workflows = files.map(
    (file) =>
      [
        file,
        Bun.YAML.parse(readFileSync(path.join(WORKFLOWS_DIR, file), 'utf8')) as Workflow,
      ] as const
  )
  if (!workflows.some(([, workflow]) => isPullRequestTriggered(workflow))) {
    console.error(
      'No workflow reads as triggered by a pull request: the trigger parsing is broken.'
    )
    process.exit(1)
  }
  const problems = workflows.flatMap(([file, workflow]) => concurrencyProblems(file, workflow))
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem)
    process.exit(1)
  }
  console.log(`Workflow concurrency OK: ${files.length} workflows checked.`)
}

if (import.meta.main) main()
