#!/usr/bin/env bun
/**
 * Ratchets written source conventions that no other check enforces, file by file, so an agent
 * copying a nearby violation gets a failing check instead of a precedent.
 *
 * The rules live in `scripts/source-conventions/`, one module per concern, each documenting its
 * rules, their scope and their fix in its header:
 *
 * - `architecture.ts`: import paths and the API surface (`relative-import`, `non-barrel-reexport`,
 *   `api-db-import`, `bare-route-handler`, `route-audit`, `v2-raw-response`,
 *   `eager-mothership-chat`, `eager-search-palette`).
 * - `runtime.ts`: logging and caching in every app and package (`log-message-tag`,
 *   `log-message-static`, `lru-cache-ceiling`).
 * - `styling.ts`: class strings and inline styles against the design tokens.
 * - `components.ts`: how UI is assembled from emcn parts, props interfaces and settings sub-views.
 * - `browser.ts`: browser APIs a shared helper owns (dialogs, the clipboard, blob downloads,
 *   find highlights), and browser globals read while rendering.
 * - `controls.ts`: how a control behaves: keyboard reach, disabled reasons, confirm actions,
 *   stable action ids and settled search terms.
 * - `copy.ts`: product copy, error toasts, ellipses and date and number formatting.
 * - `core.ts`: the file model, the scopes the rules are gated on, and shared AST helpers.
 *
 * Existing hits are counted per rule and file in `scripts/check-source-conventions.baseline.json`.
 * A file whose count rises, or that gains its first hit, fails. A count that drops also fails until
 * the baseline is rewritten, so the baseline only shrinks and a fix cannot be spent on a new hit in
 * the same file. Regenerate after removing hits: `bun run scripts/check-source-conventions.ts --update`.
 * A rule added later is admitted once with `--update --init-rule <rule>` (repeat the flag to admit
 * several), which only works while the baseline has no entry for that rule at all.
 *
 * Run: `bun run check:source-conventions`
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ARCHITECTURE } from './source-conventions/architecture'
import { BROWSER } from './source-conventions/browser'
import { COMPONENTS } from './source-conventions/components'
import { CONTROLS } from './source-conventions/controls'
import { COPY } from './source-conventions/copy'
import {
  type Check,
  describeFile,
  parseSource,
  type Violation as SourceViolation,
} from './source-conventions/core'
import { RUNTIME } from './source-conventions/runtime'
import { STYLING } from './source-conventions/styling'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASELINE = path.join(ROOT, 'scripts/check-source-conventions.baseline.json')

const HOW_TO_FIX = {
  ...ARCHITECTURE.fixes,
  ...RUNTIME.fixes,
  ...STYLING.fixes,
  ...COMPONENTS.fixes,
  ...BROWSER.fixes,
  ...CONTROLS.fixes,
  ...COPY.fixes,
}

export type Rule = keyof typeof HOW_TO_FIX
export const RULES = Object.keys(HOW_TO_FIX) as Rule[]
const CHECKS: Array<Check<Rule>> = [
  ...ARCHITECTURE.checks,
  ...RUNTIME.checks,
  ...STYLING.checks,
  ...COMPONENTS.checks,
  ...BROWSER.checks,
  ...CONTROLS.checks,
  ...COPY.checks,
]

type Counts = Record<string, number>
export type Baseline = Partial<Record<Rule, Counts>>
export type CurrentCounts = Record<Rule, Counts>
type Violation = SourceViolation<Rule>

export interface CountChange {
  rule: Rule
  file: string
  count: number
  allowed: number
}

/** Every convention violation in one file; `file` is repo-relative with forward slashes. */
export function findViolations(file: string, source: string): Violation[] {
  if (!/^(?:apps|packages)\//.test(file) || !/\.tsx?$/.test(file) || file.endsWith('.d.ts')) {
    return []
  }
  const described = describeFile(file, source)
  const wanted = CHECKS.filter((check) => check.wants(described))
  if (!wanted.length) return []
  const program = parseSource(file, source)
  return wanted.flatMap((check) => check.find(described, program))
}

/** Files whose count rose past the baseline, and baselined files whose count fell below it. */
export function compareToBaseline(
  baseline: Baseline,
  current: CurrentCounts
): { raised: CountChange[]; dropped: CountChange[] } {
  const raised: CountChange[] = []
  const dropped: CountChange[] = []
  for (const rule of RULES) {
    const before = baseline[rule] ?? {}
    const after = current[rule]
    for (const [file, count] of Object.entries(after)) {
      const allowed = before[file] ?? 0
      if (count > allowed) raised.push({ rule, file, count, allowed })
    }
    for (const [file, allowed] of Object.entries(before)) {
      const count = after[file] ?? 0
      if (count < allowed) dropped.push({ rule, file, count, allowed })
    }
  }
  return { raised, dropped }
}

/**
 * The baseline `--update` writes: every tracked rule shrunk to the current counts, never raised.
 * `initRules` admits the current hits of rules the baseline has never tracked, and nothing else.
 */
export function nextBaseline(
  baseline: Baseline,
  current: CurrentCounts,
  initRules: readonly string[] = []
): { baseline: Baseline } | { errors: string[] } {
  for (const initRule of initRules) {
    if (!(RULES as readonly string[]).includes(initRule)) {
      return {
        errors: [`--init-rule ${initRule}: not a rule in this script (${RULES.join(', ')})`],
      }
    }
    if (baseline[initRule as Rule] !== undefined) {
      return {
        errors: [
          `--init-rule ${initRule}: the baseline already tracks this rule, so its debt can only shrink. Fix the new hits instead.`,
        ],
      }
    }
  }
  const errors: string[] = []
  const next: Baseline = {}
  // Rules keep the order the file already has, so a rewrite only shows the counts that changed.
  const tracked = Object.keys(baseline).filter((rule): rule is Rule => rule in HOW_TO_FIX)
  for (const rule of new Set([...tracked, ...RULES])) {
    const before = initRules.includes(rule) ? current[rule] : baseline[rule]
    if (before === undefined) {
      if (Object.keys(current[rule]).length) {
        errors.push(
          `${rule} is not in the baseline. Admit its existing hits once with --update --init-rule ${rule}.`
        )
      }
      next[rule] = {}
      continue
    }
    const kept: Counts = {}
    for (const file of Object.keys(current[rule]).sort()) {
      const count = current[rule][file]
      const allowed = before[file] ?? 0
      if (count > allowed) {
        errors.push(
          `refused to raise ${rule} ${file}: ${count} (baseline ${allowed}); fix it instead`
        )
      }
      if (Math.min(count, allowed) > 0) kept[file] = Math.min(count, allowed)
    }
    next[rule] = kept
  }
  return errors.length ? { errors } : { baseline: next }
}

/** Tracked and untracked-but-not-ignored sources, so a new file is checked before it is staged. */
function sourceFiles(): string[] {
  const output = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', 'apps', 'packages'],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
  return [...new Set(output.split('\0'))]
    .filter((file) => /\.tsx?$/.test(file) && !file.endsWith('.d.ts'))
    .filter((file) => existsSync(path.join(ROOT, file)))
    .sort()
}

function collect(): { counts: CurrentCounts; violations: Violation[] } {
  const counts = Object.fromEntries(RULES.map((rule) => [rule, {}])) as CurrentCounts
  const violations: Violation[] = []
  for (const file of sourceFiles()) {
    for (const violation of findViolations(file, readFileSync(path.join(ROOT, file), 'utf8'))) {
      violations.push(violation)
      counts[violation.rule][file] = (counts[violation.rule][file] ?? 0) + 1
    }
  }
  return { counts, violations }
}

function total(counts: Counts | undefined): number {
  return Object.values(counts ?? {}).reduce((sum, count) => sum + count, 0)
}

/** Every value given for a repeatable flag: `--init-rule a --init-rule b` → `['a', 'b']`. */
function argValues(flag: string): string[] {
  return process.argv.flatMap((arg, index) =>
    arg === flag && index + 1 < process.argv.length ? [process.argv[index + 1]] : []
  )
}

/**
 * The committed baseline. A missing file fails closed: restore it from git. `--update --init` is
 * the only way to create one, and it accepts every current hit.
 */
function readBaseline(current: CurrentCounts): Baseline {
  if (existsSync(BASELINE)) return JSON.parse(readFileSync(BASELINE, 'utf8')) as Baseline
  if (process.argv.includes('--update') && process.argv.includes('--init')) return current
  console.error(
    `✗ ${path.relative(ROOT, BASELINE)} is missing. Restore it from git; ` +
      'create a new one only with --update --init.'
  )
  process.exit(1)
}

function main(): void {
  const { counts: current, violations } = collect()
  const baseline = readBaseline(current)

  if (process.argv.includes('--update')) {
    const result = nextBaseline(baseline, current, argValues('--init-rule'))
    if ('errors' in result) {
      for (const error of result.errors) console.error(`✗ ${error}`)
      process.exit(1)
    }
    writeFileSync(BASELINE, `${JSON.stringify(result.baseline, null, 2)}\n`)
    console.log(
      `Wrote ${path.relative(ROOT, BASELINE)}: ${RULES.map(
        (rule) => `${rule} ${total(result.baseline[rule])}`
      ).join(', ')}`
    )
    process.exit(0)
  }

  const { raised, dropped } = compareToBaseline(baseline, current)
  for (const rule of RULES) {
    const raisedHere = raised.filter((change) => change.rule === rule)
    if (raisedHere.length) {
      console.error(`✗ ${rule}: ${raisedHere.length} file(s) gained hits`)
      for (const { file, count, allowed } of raisedHere) {
        console.error(`  ${file}: ${count} (baseline ${allowed})`)
        for (const violation of violations) {
          if (violation.rule === rule && violation.file === file) {
            console.error(`    ${file}:${violation.line} ${violation.detail}`)
          }
        }
      }
      console.error(`  ${HOW_TO_FIX[rule]}\n`)
    }
    const droppedHere = dropped.filter((change) => change.rule === rule)
    if (droppedHere.length) {
      console.error(`✗ ${rule}: ${droppedHere.length} file(s) dropped below the baseline`)
      for (const { file, count, allowed } of droppedHere) {
        console.error(`  ${file}: ${count} (baseline ${allowed})`)
      }
    }
  }

  if (raised.length || dropped.length) {
    if (dropped.length) {
      console.error(
        '\nCounts dropped — shrink the baseline so they cannot creep back: ' +
          'bun run scripts/check-source-conventions.ts --update'
      )
    }
    if (raised.length) console.error('\nNever raise the baseline to make a new hit pass.')
    if (raised.length && dropped.some((change) => change.count === 0)) {
      console.error(
        'If a regressed file is a baselined file you only moved (git mv), move its entry to the ' +
          `new path in ${path.relative(ROOT, BASELINE)}; its count may not grow.`
      )
    }
    process.exit(1)
  }

  console.log(
    `✓ source conventions (${RULES.map((rule) => `${rule} ${total(current[rule])}`).join(', ')} baselined)`
  )
}

if (import.meta.main) main()
