#!/usr/bin/env bun
/**
 * Ratchets explicit `any` and non-null assertions (`value!`) down, file by file.
 *
 * CLAUDE.md forbids `any` ("use precise types or `unknown` with guards"), but Biome's
 * `suspicious/noExplicitAny` and `style/noNonNullAssertion` are off repo-wide because thousands of
 * existing hits predate the rule. With the rules off nothing stops a new one, and an agent copying
 * a nearby `as any` has no signal it is wrong. This check counts every `any` type and every `value!`
 * per file with oxlint's `typescript/no-explicit-any` and `typescript/no-non-null-assertion`, and
 * compares the counts with `scripts/check-explicit-any.baseline.json`. It skips every path
 * `biome.json` ignores.
 *
 * oxlint counts instead of Biome because Biome spends about 25 times the CPU to give the same
 * per-file counts, and in CI that starves the audits running beside this one. The two differ only
 * where oxlint is stricter: it also counts an `any` constraint (`<T extends any>`) and each `!` of a
 * doubled `x!!`.
 *
 * - A file whose count rises, or a file that gains its first hit, fails.
 * - A file whose count drops fails until the baseline is rewritten, so the baseline only shrinks
 *   and a fix cannot be silently spent on a new `any` elsewhere in the same file.
 * - A suppression comment that could cover either rule fails outright: an `oxlint-disable` or
 *   `eslint-disable` directive would hide a hit from the count, and a `biome-ignore` names the rule
 *   this check stands in for.
 * - A file oxlint cannot parse fails, since it would be undercounted.
 *
 * Regenerate after removing hits: `bun run scripts/check-explicit-any.ts --update`.
 *
 * Run: `bun run check:explicit-any`
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parse } from '@babel/parser'
import { getErrorMessage } from '@sim/utils/errors'
import { localBin } from './local-bin'

const ROOT = path.resolve(import.meta.dir, '..')
const BASELINE = path.join(ROOT, 'scripts/check-explicit-any.baseline.json')

const METRICS = {
  explicitAny: 'typescript/no-explicit-any',
  nonNullAssertion: 'typescript/no-non-null-assertion',
} as const

type Metric = keyof typeof METRICS
type Counts = Record<string, number>
type Baseline = Record<Metric, Counts>

const HOW_TO_FIX: Record<Metric, string> = {
  explicitAny:
    'Replace `any` with a precise type, or `unknown` narrowed by a guard (CLAUDE.md "TypeScript": no `any`). ' +
    'For untyped payloads use the `@sim/utils/object` and `@sim/utils/coerce` readers.',
  nonNullAssertion:
    'Replace `value!` with a real check (early return, `??` default, or a guard that throws a named error).',
}

/** `biome.json` ignore globs, so this check covers the same files the linter does. */
function biomeIgnores(): string[] {
  const config = JSON.parse(readFileSync(path.join(ROOT, 'biome.json'), 'utf8')) as {
    files: { includes: string[] }
  }
  // Biome globs are relative to the root; an ignore pattern without a slash (`uploads`) would
  // match that name in every folder, so anchor each one that does not start with `**/`.
  return config.files.includes
    .filter((pattern) => pattern.startsWith('!'))
    .map((pattern) => pattern.slice(1))
    .map((pattern) => `--ignore-pattern=${pattern.startsWith('**/') ? pattern : `/${pattern}`}`)
}

/** oxlint's JSON report names a rule `typescript(no-explicit-any)`; parse errors carry no code. */
interface OxlintDiagnostic {
  code?: string
  message: string
  filename: string
  labels?: { span: { line: number } }[]
}

/** Runs the two oxlint rules once and counts their diagnostics per file. */
function collect(): Baseline {
  const result = Bun.spawnSync(
    [
      localBin('oxlint'),
      '--disable-nested-config',
      '-A',
      'all',
      ...Object.values(METRICS).flatMap((rule) => ['-D', rule]),
      ...biomeIgnores(),
      '--format=json',
      'apps',
      'packages',
      'scripts',
    ],
    { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' }
  )
  const stdout = result.stdout.toString()
  // Hits exit 1 like any other finding, so only a run without a JSON report is a crash.
  if (!stdout.trimStart().startsWith('{')) {
    console.error(`oxlint failed (exit ${result.exitCode}):\n${result.stderr.toString()}${stdout}`)
    process.exit(1)
  }
  const diagnostics = (JSON.parse(stdout) as { diagnostics: OxlintDiagnostic[] }).diagnostics
  const counts: Baseline = { explicitAny: {}, nonNullAssertion: {} }
  const ruleToMetric = new Map<string, Metric>(
    Object.entries(METRICS).map(([metric, rule]) => [
      rule.replace(/^(\w+)\/(.+)$/, '$1($2)'),
      metric as Metric,
    ])
  )
  // A file oxlint cannot parse yields an undercount, so a parse error fails the audit outright.
  const unparsable = diagnostics.filter((diagnostic) => !diagnostic.code)
  if (unparsable.length) {
    console.error(
      `✗ oxlint could not parse ${unparsable.length} location(s); fix the syntax first:`
    )
    for (const diagnostic of unparsable) {
      console.error(
        `  ${diagnostic.filename}:${diagnostic.labels?.[0]?.span.line ?? '?'} ${diagnostic.message}`
      )
    }
    process.exit(1)
  }
  for (const diagnostic of diagnostics) {
    const metric = diagnostic.code && ruleToMetric.get(diagnostic.code)
    if (!metric) continue
    counts[metric][diagnostic.filename] = (counts[metric][diagnostic.filename] ?? 0) + 1
  }
  return counts
}

/** The Biome rules this check stands in for; a `biome-ignore` naming one is refused. */
const BIOME_RULES = ['lint/suspicious/noExplicitAny', 'lint/style/noNonNullAssertion']

/** Files oxlint lints, so the only ones where a disable directive can hide a hit. */
const LINTED_FILE = /\.[cm]?[jt]sx?$/

/**
 * Suppression comments that cover either rule: an `oxlint-disable` / `eslint-disable` directive
 * that is bare or names one of the rules (oxlint honors both spellings, so either would hide a hit
 * from the count), and a `biome-ignore` for either Biome rule, its group (`lint/suspicious`), or
 * bare `lint`. Comments are read from the parser, so a directive trailing code counts and the
 * same text inside a string literal (a test fixture) does not.
 */
function suppressions(): string[] {
  const biomeCovering = BIOME_RULES.map((rule) => {
    const [, group, name] = rule.split('/')
    return `/${group}(/${name})?`
  }).join('|')
  const oxlintRules = Object.values(METRICS)
    .map((rule) => rule.split('/')[1])
    .join('|')
  const directive = new RegExp(
    String.raw`^(biome-ignore(-all|-start)?\s+lint(${biomeCovering})?([\s:(]|$)` +
      String.raw`|(eslint|oxlint)-disable(-next-line|-line)?(\s*(--|$)|\s.*(${oxlintRules})))`
  )
  // A fixed-string pass finds the few files worth parsing.
  const result = Bun.spawnSync(
    [
      'git',
      'grep',
      '-lzF',
      '--untracked',
      ...['biome-ignore', 'eslint-disable', 'oxlint-disable'].flatMap((needle) => ['-e', needle]),
      '--',
      'apps',
      'packages',
      'scripts',
    ],
    { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' }
  )
  // git grep exits 1 when nothing matches.
  if (result.exitCode > 1) {
    console.error(`git grep failed:\n${result.stderr.toString()}`)
    process.exit(1)
  }
  const hits: string[] = []
  for (const file of result.stdout.toString().split('\0').filter(Boolean)) {
    if (!LINTED_FILE.test(file)) continue
    let comments: ReturnType<typeof parse>['comments']
    try {
      comments = parse(readFileSync(path.join(ROOT, file), 'utf8'), {
        sourceType: 'module',
        plugins: ['typescript', ...(file.endsWith('x') ? (['jsx'] as const) : []), 'decorators'],
        errorRecovery: true,
      }).comments
    } catch (error) {
      // Unreadable comments could hide a directive, so the file is reported rather than skipped.
      hits.push(`${file}: could not be parsed for suppression comments (${getErrorMessage(error)})`)
      continue
    }
    for (const comment of comments ?? []) {
      const text = comment.value.trim()
      if (directive.test(text)) hits.push(`${file}:${comment.loc?.start.line ?? '?'}: ${text}`)
    }
  }
  return hits
}

function sorted(counts: Counts): Counts {
  return Object.fromEntries(
    Object.keys(counts)
      .sort()
      .map((file) => [file, counts[file]])
  )
}

function total(counts: Counts): number {
  return Object.values(counts).reduce((sum, count) => sum + count, 0)
}

const current = collect()
/**
 * The committed baseline. A missing file fails closed: restore it from git. `--update --init`
 * is the only way to create one, and it accepts every current hit.
 */
function readBaseline(): Baseline {
  if (existsSync(BASELINE)) return JSON.parse(readFileSync(BASELINE, 'utf8')) as Baseline
  if (process.argv.includes('--update') && process.argv.includes('--init')) return current
  console.error(
    `✗ ${path.relative(ROOT, BASELINE)} is missing. Restore it from git; ` +
      'create a new one only with --update --init.'
  )
  process.exit(1)
}

const baseline = readBaseline()

/** Per-file counts clamped to the baseline, so an update can only lower them. */
function shrunkTo(after: Counts, before: Counts): Counts {
  return Object.fromEntries(
    Object.entries(after)
      .map(([file, count]): [string, number] => [file, Math.min(count, before[file] ?? 0)])
      .filter(([, count]) => count > 0)
  )
}

const suppressed = suppressions()
if (suppressed.length) {
  console.error(
    `✗ ${suppressed.length} suppression comment(s) hide an \`any\` or \`!\` from this check:`
  )
  for (const line of suppressed) console.error(`  ${line}`)
  console.error('  Delete the suppression and fix the type instead.\n')
}

if (process.argv.includes('--update')) {
  if (suppressed.length) process.exit(1)
  const next: Baseline = {
    explicitAny: sorted(shrunkTo(current.explicitAny, baseline.explicitAny ?? {})),
    nonNullAssertion: sorted(shrunkTo(current.nonNullAssertion, baseline.nonNullAssertion ?? {})),
  }
  const raised = (Object.keys(METRICS) as Metric[]).flatMap((metric) =>
    Object.entries(current[metric])
      .filter(([file, count]) => count > (baseline[metric]?.[file] ?? 0))
      .map(
        ([file, count]) =>
          `  ${metric} ${file}: ${count} (baseline ${baseline[metric]?.[file] ?? 0})`
      )
  )
  if (raised.length) {
    console.error(`✗ refused to raise the baseline for ${raised.length} file(s); fix them instead:`)
    console.error(raised.sort().join('\n'))
    process.exit(1)
  }
  writeFileSync(BASELINE, `${JSON.stringify(next, null, 2)}\n`)
  console.log(
    `Wrote ${path.relative(ROOT, BASELINE)}: ${total(next.explicitAny)} explicit any, ` +
      `${total(next.nonNullAssertion)} non-null assertions`
  )
  process.exit(0)
}

let regressed = 0
let stale = 0
/** A baselined file no longer has any hits, so a regression elsewhere may be the same file renamed. */
let vanished = false

for (const metric of Object.keys(METRICS) as Metric[]) {
  const before = baseline[metric] ?? {}
  const after = current[metric]
  const regressions: string[] = []
  for (const [file, count] of Object.entries(after)) {
    const allowed = before[file] ?? 0
    if (count > allowed) regressions.push(`  ${file}: ${count} (baseline ${allowed})`)
  }
  const shrunk = Object.entries(before)
    .filter(([file, count]) => (after[file] ?? 0) < count)
    .map(([file, count]) => `  ${file}: ${after[file] ?? 0} (baseline ${count})`)
  if (Object.keys(before).some((file) => !(file in after))) vanished = true
  if (regressions.length) {
    console.error(`✗ ${metric}: ${regressions.length} file(s) gained ${METRICS[metric]} hits`)
    console.error(regressions.sort().join('\n'))
    console.error(`  ${HOW_TO_FIX[metric]}`)
    console.error(`  List them: bunx oxlint -A all -D ${METRICS[metric]} <file>\n`)
  }
  if (shrunk.length) {
    console.error(`✗ ${metric}: ${shrunk.length} file(s) dropped below the baseline`)
    console.error(shrunk.sort().join('\n'))
  }
  regressed += regressions.length
  stale += shrunk.length
}

if (regressed || stale || suppressed.length) {
  if (stale) {
    console.error(
      '\nCounts dropped — shrink the baseline so they cannot creep back: ' +
        'bun run scripts/check-explicit-any.ts --update'
    )
  }
  if (regressed) console.error('\nNever raise the baseline to make a new `any` or `!` pass.')
  if (regressed && vanished) {
    console.error(
      `If a regressed file is a baselined file you only moved (git mv), move its entry to the new ` +
        `path in ${path.relative(ROOT, BASELINE)}; its count may not grow.`
    )
  }
  process.exit(1)
}

console.log(
  `✓ explicit any (${total(current.explicitAny)} baselined) and non-null assertions ` +
    `(${total(current.nonNullAssertion)} baselined)`
)
