#!/usr/bin/env bun
/**
 * Keeps code that free features run out of the Enterprise license.
 *
 * `apps/sim/ee/` is under the Sim Enterprise License, which forbids production use without a
 * subscription. So code a free feature executes must never load a module under `ee/`, or every
 * self-hosted install without a subscription would be running Enterprise code. Code outside
 * `ee/` may import `@/ee/...` only from a surface the enterprise feature gates: its own route,
 * page, tool or component, or a call made only when the organization has the feature
 * configured (see `.claude/rules/sim-architecture.md`, "Enterprise features").
 *
 * Whether an importer is such a surface is a judgment, not something a scan can decide. So the
 * gated surfaces are listed in `scripts/check-ee-imports.baseline.json`, as the enterprise
 * features each file outside `ee/` may load, and this check fails on any import the list does
 * not cover. A new import from a free path should move the shared code out of `ee/` instead. A
 * genuinely gated new surface is recorded with `--update`, which puts it in the PR's diff for
 * review. A listed entry that no longer matches an import also fails, so the list can't keep
 * allowing an import that was removed.
 *
 * An entry records how the file loads the feature: `<feature>` for a static import, which runs
 * whenever the file loads, and `<feature> (on demand)` for `import()`, which runs only when that
 * call is reached. So turning an on-demand load into a static one changes the list and needs
 * review too.
 *
 * Type-only imports are not counted, whether the whole declaration or every name in it is marked
 * `type`: they are erased at build time and never run. Comments are ignored. Tests, their helpers
 * and fixtures, and the app's own scripts are not counted either, since they don't ship.
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dir, '..')
const BASELINE_PATH = path.join(ROOT, 'scripts/check-ee-imports.baseline.json')

const SOURCE = /^apps\/sim\/.*\.(?:ts|tsx|js|jsx|mjs)$/
const NOT_SHIPPED =
  /(?:\.test\.|\.spec\.|\.integration\.|\.test-helpers\.|\/__tests__\/|\/__integration__\/|\/e2e\/|^apps\/sim\/scripts\/)/
const INSIDE_EE = /^apps\/sim\/ee\//

/** Static imports and re-exports, with their clause (group 1) and the feature (group 2). */
const STATIC_IMPORT =
  /\b(?:import|export)\s+([^;'"()]*?)\s*(?:\bfrom\s+)?['"]@\/ee\/([\w-]+)[^'"]*['"]/g
/** `import()` and `require()` of a feature. */
const ON_DEMAND_IMPORT = /\b(?:import|require)\s*\(\s*['"]@\/ee\/([\w-]+)[^'"]*['"]/g
/** Block comments, and line comments that start a line or follow whitespace (not `https://`). */
const COMMENT = /\/\*[\s\S]*?\*\/|(?:^|(?<=\s))\/\/[^\n]*/g

/** Whether a static clause is erased at build time: `type ...`, or braces naming only types. */
function isTypeOnly(clause: string): boolean {
  if (/^type\b/.test(clause)) return true
  const names = /^\{([^}]*)\}$/.exec(clause)?.[1]
  if (!names) return false
  const items = names
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  return items.length > 0 && items.every((name) => name.startsWith('type '))
}

/** Each file outside `ee/` mapped to the enterprise features it may load, both sorted. */
type Baseline = Record<string, string[]>

function trackedSources(): string[] {
  const listed = spawnSync('git', ['ls-files', '-z', 'apps/sim'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
  if (listed.status !== 0) {
    console.error(`ee import audit failed: \`git ls-files\` exited ${listed.status}.`)
    process.exit(1)
  }
  return listed.stdout
    .split('\0')
    .filter((file) => SOURCE.test(file) && !INSIDE_EE.test(file) && !NOT_SHIPPED.test(file))
}

async function currentImports(): Promise<Baseline> {
  const found: Baseline = {}
  await Promise.all(
    trackedSources().map(async (file) => {
      const text = await Bun.file(path.join(ROOT, file)).text()
      if (!text.includes('@/ee/')) return
      const code = text.replace(COMMENT, '')
      const features = new Set<string>()
      for (const [, clause, feature] of code.matchAll(STATIC_IMPORT)) {
        if (!isTypeOnly(clause.trim())) features.add(feature)
      }
      for (const [, feature] of code.matchAll(ON_DEMAND_IMPORT))
        features.add(`${feature} (on demand)`)
      if (features.size > 0) found[file] = [...features].sort()
    })
  )
  return Object.fromEntries(Object.entries(found).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}

function pairs(map: Baseline): Set<string> {
  return new Set(
    Object.entries(map).flatMap(([file, features]) => features.map((f) => `${file} → ee/${f}`))
  )
}

const current = await currentImports()

if (process.argv.includes('--update')) {
  await Bun.write(BASELINE_PATH, `${JSON.stringify(current, null, 2)}\n`)
  spawnSync('bun', ['fmt', BASELINE_PATH], { cwd: ROOT, stdio: 'ignore' })
  console.log(`ee import baseline rewritten (${pairs(current).size} allowed imports).`)
  process.exit(0)
}

const allowed = pairs((await Bun.file(BASELINE_PATH).json()) as Baseline)
const found = pairs(current)
const unlisted = [...found].filter((pair) => !allowed.has(pair))
const stale = [...allowed].filter((pair) => !found.has(pair))

if (unlisted.length > 0 || stale.length > 0) {
  console.error('ee import audit failed.')
  for (const pair of unlisted) console.error(`  not a listed enterprise surface: ${pair}`)
  for (const pair of stale) console.error(`  listed but no longer imported: ${pair}`)
  console.error(
    [
      '',
      '  Code a free feature runs must not load apps/sim/ee (Sim Enterprise License). Move the',
      '  shared part out of ee/ instead. Only a surface the enterprise feature gates (its route,',
      '  page, tool, or a call made only when the feature is configured) may import it: record',
      '  one with `bun run scripts/check-ee-imports.ts --update`, which also drops removed imports.',
    ].join('\n')
  )
  process.exit(1)
}

console.log(`✓ ee imports (${found.size} imports from enterprise surfaces)`)
