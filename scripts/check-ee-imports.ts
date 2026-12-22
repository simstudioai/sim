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
 * Type-only imports are not counted: they are erased at build time and never run. Tests, their
 * helpers and fixtures, and the app's own scripts are not counted either, since they don't ship.
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dir, '..')
const BASELINE_PATH = path.join(ROOT, 'scripts/check-ee-imports.baseline.json')

const SOURCE = /^apps\/sim\/.*\.(?:ts|tsx|js|jsx|mjs)$/
const NOT_SHIPPED =
  /(?:\.test\.|\.spec\.|\.integration\.|\.test-helpers\.|\/__tests__\/|\/__integration__\/|\/e2e\/|^apps\/sim\/scripts\/)/
const INSIDE_EE = /^apps\/sim\/ee\//

/**
 * Value imports of `@/ee/<feature>`: static imports and re-exports that are not type-only,
 * dynamic `import()` and `require()`. A `type`-only clause is filtered out below.
 */
const EE_IMPORT =
  /(?:\b(?:import|export)\s+(type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?|\bimport\s*\(\s*|\brequire\s*\(\s*)['"]@\/ee\/([\w-]+)[^'"]*['"]/g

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
      const features = new Set<string>()
      for (const match of text.matchAll(EE_IMPORT)) {
        if (!match[1]) features.add(match[2])
      }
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
