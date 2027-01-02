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
 * Splits `code` at each `separator` outside parentheses; null when the parentheses do not
 * balance. String literals must already be blanked out.
 */
function splitTopLevel(code: string, separator: string): string[] | null {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '(') depth++
    else if (code[i] === ')' && --depth < 0) return null
    else if (depth === 0 && code.startsWith(separator, i)) {
      parts.push(code.slice(start, i).trim())
      start = i + separator.length
    }
  }
  return depth === 0 ? [...parts, code.slice(start).trim()] : null
}

/**
 * Whether a `${{ }}` expression in the group evaluates to the PR number for a pull request run,
 * with a `||` fallback after it when the workflow also runs for other events (without one, those
 * runs all share a group). `a && b || c` yields `b` when `a` holds, so the number must be the last
 * `&&` term before the first `||`: bare, or an argument of `format()`. Anywhere else (a condition,
 * a comparison, an index, a longer property that reads as null) it does not name the group.
 */
function groupSeparatesPullRequests(group: string, needsFallback: boolean): boolean {
  return [...group.matchAll(/\$\{\{([\s\S]*?)\}\}/g)].some(([, expression]) => {
    // Blank out string literals (`''` escapes a quote) so only evaluated text counts.
    const code = expression.replace(/'(?:''|[^'])*'/g, (literal) => ' '.repeat(literal.length))
    const [first = '', ...fallbacks] = splitTopLevel(code, '||') ?? []
    const value = splitTopLevel(first, '&&')?.at(-1) ?? ''
    const formatArgs = /^format\s*\(([\s\S]*)\)$/i.exec(value)?.[1]
    const keyed =
      value === PR_NUMBER ||
      (formatArgs !== undefined &&
        (splitTopLevel(formatArgs, ',')?.slice(1).includes(PR_NUMBER) ?? false))
    return keyed && (!needsFallback || fallbacks.length > 0)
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
        `${file} (${where}): for a pull request run the group must evaluate to ${PR_NUMBER} (bare or in format())${otherTriggers ? ', with a || fallback after it for other events,' : ''} so a pull request run never shares a group with a push, schedule or manual run`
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
