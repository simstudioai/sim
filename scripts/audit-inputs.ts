/**
 * Root files that only audits and the root script tests read, so the CI planner can skip
 * application suites when they change.
 *
 * A file qualifies only if every way CI reaches it is one of two consumers: a `checks` job that
 * never reads the plan (`needs.changes.outputs`), which runs identically whatever the plan says,
 * or the root script tests, which the planner then selects. Candidates are:
 *
 * - `scripts/check-*.ts`, run by a root `check:*` script;
 * - a root script test (`scripts/**\/*.test.ts`), which only `test:scripts` collects;
 * - an audit's data, `scripts/<audit>.baseline.json` or an entry of {@link AUDIT_DATA}, while
 *   the audit reading it qualifies.
 *
 * A candidate's references are its path stem and every root script that runs it, transitively,
 * plus the runners that derive their lists from script names: `check:audits` for an audit
 * run-audits owns, `generate` for a `generate:*` script. Any non-comment mention of one, outside
 * a qualifying file, this module, and the plan-independent jobs of the checks workflow,
 * disqualifies the candidate: an import, a spawn, a workflow step, a path filter. The planner
 * sees root files, `scripts/`, `.github/`, and every `package.json` and `turbo.json`; the rest of
 * the tree is held to the same rule by `check:ci-audit-inputs`, which runs on every pull request
 * whatever the plan.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

/** `check:*` scripts run-audits deliberately does not own, and why. */
const EXCLUDED_AUDITS: Record<string, string> = {
  'check:audits': 'this runner',
  'check:migrations': 'diffs against a git base ref (origin/staging by default)',
  'check:sdk-names-frozen': 'diffs against a git base ref (origin/staging by default)',
  'check:api-validation': 'superseded by the :strict variant, which this runner does run',
  'check:test-types': 'type-checks all of apps/sim with its tests; its own `test-types` CI job',
}

/** Audit data not named `scripts/<audit>.baseline.json`, keyed to the root script reading it. */
const AUDIT_DATA: Record<string, string> = {
  'knip.jsonc': 'check:unused-exports',
  'scripts/test-patterns-baseline.json': 'check:test-patterns',
}

const AUDIT_SOURCE = /^bun run (scripts\/check-[\w-]+\.ts)(\s|$)/
const SCRIPT_TEST = /^scripts\/.+\.test\.ts$/
/** Prose: guidance, rules, and docs name files without running them. */
const DOCUMENT = /\.(md|mdx|mdc)$|^\.(agents|claude|cursor)\//
const SCRIPT_SOURCE = /\.[cm]?[jt]sx?$|\.jsonc?$/
/**
 * Whether a line is only a comment, which can name a file but never runs or imports it: `//`,
 * a block comment line, or `#` outside JavaScript (where `#` starts a private field).
 */
function isComment(file: string, line: string): boolean {
  return SCRIPT_SOURCE.test(file)
    ? /^\s*(\/\/|\*|\/\*(?!.*\*\/\s*\S))/.test(line)
    : /^\s*#/.test(line)
}
const PLANNER_VISIBLE = /^(\.github|scripts)\/|^[^/]+$|(^|\/)(package|turbo)\.json$/
const CHECKS_WORKFLOW = '.github/workflows/checks.yml'
const THIS_FILE = 'scripts/audit-inputs.ts'

interface CandidateEntry {
  references: Set<string>
  /** The audit source a data file belongs to; the file qualifies only while it does. */
  owner?: string
}

/** The `check:*` scripts run-audits owns, in manifest order. */
export function ownedAudits(scripts: Record<string, string>): string[] {
  return Object.keys(scripts).filter(
    (name) => name.startsWith('check:') && !(name in EXCLUDED_AUDITS)
  )
}

/**
 * Every reference a line makes: each run of path or script-name characters, and each prefix of
 * it ending before a dot, so `./check-x`, `scripts/check-x.ts` and `check-x.test.ts` all mention
 * `check-x`, while `check-xy` and `run-check-x` do not.
 */
function mentions(line: string): string[] {
  const found: string[] = []
  for (const [word] of line.matchAll(/[\w.:-]+/g)) {
    found.push(word)
    for (let dot = word.indexOf('.'); dot > 0; dot = word.indexOf('.', dot + 1))
      found.push(word.slice(0, dot))
  }
  return found
}

/**
 * Indexes of the checks-workflow lines that run whatever the plan says: jobs other than the
 * planner (`changes`) that need nothing but it, have no job-level `if`, and never read another
 * job's results, minus YAML anchors, whose steps another job can reuse.
 */
function planIndependentLines(workflow: string): Set<number> {
  const lines = workflow.split('\n')
  const independent = new Set<number>()
  let start = -1
  const close = (end: number) => {
    const job = lines.slice(start + 1, end)
    const needs = job.filter((line) => /^ {4}needs:/.test(line))
    if (
      start >= 0 &&
      lines[start].trim() !== 'changes:' &&
      needs.every((line) => /^ {4}needs: \[?changes\]?\s*$/.test(line)) &&
      !job.some((line) => /^ {4}if:/.test(line) || /needs(\.|\[)/.test(line))
    )
      for (let index = start; index < end; index++) independent.add(index)
    start = -1
  }
  const jobs = lines.indexOf('jobs:')
  for (let index = jobs + 1; jobs >= 0 && index < lines.length; index++) {
    if (/^ {2}[\w-]+:\s*$/.test(lines[index])) {
      close(index)
      start = index
    } else if (/^\S/.test(lines[index])) close(index)
  }
  close(lines.length)
  const indent = (line: string) => line.length - line.trimStart().length
  lines.forEach((line, index) => {
    if (!/(^|\s)&[\w-]+/.test(line)) return
    independent.delete(index)
    for (let next = index + 1; next < lines.length; next++) {
      if (lines[next].trim() !== '' && indent(lines[next]) <= indent(line)) break
      independent.delete(next)
    }
  })
  return independent
}

function run(root: string, args: string[], allowed = [0]): string {
  const result = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
  if (result.status === null || !allowed.includes(result.status))
    throw new Error(`git ${args[0]}: ${result.stderr || result.error || result.status}`)
  return result.stdout
}

function candidates(root: string, tracked: Set<string>): Map<string, CandidateEntry> {
  const scripts: Record<string, string> =
    JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts ?? {}
  const owned = new Set(ownedAudits(scripts))
  const sources = new Map<string, string>()
  for (const [name, command] of Object.entries(scripts)) {
    const file = command.match(AUDIT_SOURCE)?.[1]
    if (file && tracked.has(file)) sources.set(name, file)
  }
  const found = new Map<string, CandidateEntry>()
  for (const file of tracked) {
    if (SCRIPT_TEST.test(file) || [...sources.values()].includes(file))
      found.set(file, { references: new Set([basename(file).replace(/\.ts$/, '')]) })
  }
  for (const file of tracked) {
    const owner = file.endsWith('.baseline.json')
      ? file.replace(/\.baseline\.json$/, '.ts')
      : sources.get(AUDIT_DATA[file] ?? '')
    if (owner && found.has(owner) && !SCRIPT_TEST.test(owner))
      found.set(file, { references: new Set([basename(file)]), owner })
  }
  for (const { references } of found.values()) {
    for (let grew = true; grew; ) {
      grew = false
      for (const [name, command] of Object.entries(scripts)) {
        if (references.has(name) || !mentions(command).some((word) => references.has(word)))
          continue
        references.add(name)
        if (owned.has(name)) references.add('check:audits')
        if (name.startsWith('generate:')) references.add('generate')
        grew = true
      }
    }
  }
  return found
}

/**
 * The references a file makes on its non-comment lines, minus the given line indexes. This
 * module names audit data by design, so only its imports count.
 */
function referencesIn(
  root: string,
  file: string,
  skip?: Set<number>,
  importsOnly = false
): Set<string> {
  const words = new Set<string>()
  readFileSync(join(root, file), 'utf8')
    .split('\n')
    .forEach((line, index) => {
      if (isComment(file, line) || skip?.has(index)) return
      if (importsOnly && !/\bimport\b|\brequire\(/.test(line)) return
      for (const word of mentions(line)) words.add(word)
    })
  return words
}

function classify(root: string): { members: Set<string>; found: Map<string, CandidateEntry> } {
  const tracked = new Set(run(root, ['ls-files', '-z']).split('\0').filter(Boolean))
  const found = candidates(root, tracked)
  const independent = tracked.has(CHECKS_WORKFLOW)
    ? planIndependentLines(readFileSync(join(root, CHECKS_WORKFLOW), 'utf8'))
    : undefined
  const referencers = [...tracked]
    .filter((file) => PLANNER_VISIBLE.test(file) && file !== 'package.json' && !DOCUMENT.test(file))
    .map((file) => ({
      file,
      words: referencesIn(
        root,
        file,
        file === CHECKS_WORKFLOW ? independent : undefined,
        file === THIS_FILE
      ),
    }))
  const members = new Set(found.keys())
  for (let shrank = true; shrank; ) {
    shrank = false
    for (const [file, { references, owner }] of found) {
      if (!members.has(file)) continue
      const referenced = referencers.some(
        ({ file: other, words }) =>
          !members.has(other) && [...references].some((reference) => words.has(reference))
      )
      if (referenced || (owner && !members.has(owner))) {
        members.delete(file)
        shrank = true
      }
    }
  }
  return { members, found }
}

/** Root files only audits and the root script tests read, at the checked-out revision. */
export function auditOnlyInputs(root: string): Set<string> {
  return classify(root).members
}

/**
 * Non-comment lines outside the planner's view that reference an audit-only input, as
 * `path:line:text`. Any one makes the planner's classification unsound.
 */
export function unseenReferences(root: string): string[] {
  const { members, found } = classify(root)
  const references = new Set(
    [...members].flatMap((file) => [...(found.get(file)?.references ?? [])])
  )
  if (references.size === 0) return []
  // One fixed string per candidate class keeps the search one fast pass; `mentions` then matches
  // exact references.
  const prefilter = new Set(
    [...references].map(
      (reference) =>
        ['check:', 'check-', '.test.ts', 'baseline'].find((part) =>
          (reference.endsWith('.test') ? `${reference}.ts` : reference).includes(part)
        ) ?? reference
    )
  )
  const patterns = [...prefilter].flatMap((part) => ['-e', part])
  return run(root, ['grep', '-n', '-I', '-F', ...patterns], [0, 1])
    .split('\n')
    .filter((hit) => {
      const [file, , ...text] = hit.split(':')
      const line = text.join(':')
      // A script name runs only from code or a shell; JSON outside the planner's view is data.
      const names = !file.endsWith('.json')
      return (
        hit !== '' &&
        !PLANNER_VISIBLE.test(file) &&
        !DOCUMENT.test(file) &&
        !isComment(file, line) &&
        mentions(line).some((word) => references.has(word) && (names || !word.includes(':')))
      )
    })
}
