#!/usr/bin/env bun
/**
 * Generates the `inputs` of `apps/sim`'s `ci:e2e-docs-platform` task: every module the docs
 * platform harness (`apps/sim/scripts/test-docs-search-provider-e2e.ts`) loads, as resolved by
 * Bun's bundler, plus the manifests and tsconfigs that decide how those modules resolve.
 *
 * The CI planner (`scripts/ci-plan.ts`) selects the platform docs acceptance from that task, so
 * the suite runs for a change to a module the harness can load and skips the rest of the app.
 * It used to depend on all of `ci:server`, which ran a docs build and the platform check for
 * nearly every app change.
 *
 * The list cannot go stale in a way that skips the suite: a new module only enters the harness's
 * graph through an edit to a module already in it, which selects the suite, and the regenerated
 * `apps/sim/turbo.json` that `check:docs-platform-inputs` then demands changes the task's own
 * configuration, which selects it too.
 *
 * Usage:
 *   bun run scripts/generate-docs-platform-inputs.ts
 *   bun run scripts/generate-docs-platform-inputs.ts --check
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { localBin } from './local-bin'

const ROOT = resolve(import.meta.dir, '..')
const APP = join(ROOT, 'apps/sim')
const HARNESS = join(APP, 'scripts/test-docs-search-provider-e2e.ts')
const TURBO_CONFIG = join(APP, 'turbo.json')
const TASK = 'ci:e2e-docs-platform'
const CHECK_MODE = process.argv.includes('--check')
/** Files the harness never loads; {@link TEST_INPUT_EXCLUSIONS} drops them from the globs. */
const TEST_FILE = /\.(test|spec)\.[^/]*$|\.integration\.ts$/
const TEST_INPUT_EXCLUSIONS = [
  '!**/*.test.*',
  '!**/*.spec.*',
  '!**/*.integration.ts',
  '!$TURBO_ROOT$/packages/**/*.test.*',
  '!$TURBO_ROOT$/packages/**/*.spec.*',
  '!$TURBO_ROOT$/packages/**/*.integration.ts',
]

/**
 * Repository-relative paths of every workspace source file the harness can load.
 *
 * Read from the files the bundler loads, not its metafile: the metafile omits modules that tree
 * shaking drops from `sideEffects: false` packages, which `bun` still evaluates at runtime.
 */
async function harnessModules(): Promise<string[]> {
  const loaded = new Set<string>()
  const result = await Bun.build({
    entrypoints: [HARNESS],
    target: 'bun',
    throw: false,
    plugins: [
      {
        name: 'record-workspace-modules',
        setup(build) {
          // Installed dependencies stay external: bun.lock changes already run every check.
          build.onResolve({ filter: /.*/ }, (args) => {
            if (!args.importer) return undefined
            let resolved: string
            try {
              resolved = Bun.resolveSync(args.path, dirname(args.importer))
            } catch {
              return undefined
            }
            return !isAbsolute(resolved) || resolved.includes(`${sep}node_modules${sep}`)
              ? { path: args.path, external: true }
              : undefined
          })
          build.onLoad({ filter: /.*/, namespace: 'file' }, (args) => {
            loaded.add(args.path)
            return undefined
          })
        },
      },
    ],
  })
  if (!result.success) {
    throw new Error(
      `Could not resolve the docs platform harness:\n${result.logs.map(String).join('\n')}`
    )
  }
  return [...loaded].map((path) => {
    const file = relative(ROOT, path).split(sep).join('/')
    if (file.includes('node_modules/') || !/^(apps\/sim|packages)\//.test(file)) {
      throw new Error(`The docs platform harness loads a module outside its inputs: ${file}`)
    }
    return file
  })
}

function repoFiles(...paths: string[]): string[] {
  const listed = spawnSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...paths],
    {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    }
  )
  if (listed.status !== 0) throw new Error(`git ls-files failed:\n${listed.stderr}`)
  return listed.stdout.split('\0').filter(Boolean)
}

/**
 * Replaces each directory whose every file (committed or not yet staged) is an input with one `dir/**` glob, which
 * keeps the list reviewable and also selects the suite for a file added there. Test files never
 * load into the harness, so they neither block a directory nor count as inputs.
 */
function collapse(files: Set<string>, present: string[]): string[] {
  const missing = new Set<string>()
  for (const file of present) {
    if (TEST_FILE.test(file) || files.has(file)) continue
    const parts = file.split('/')
    for (let depth = 1; depth < parts.length; depth++) missing.add(parts.slice(0, depth).join('/'))
  }
  return [
    ...new Set(
      [...files].map((file) => {
        const parts = file.split('/')
        for (let depth = 1; depth < parts.length; depth++) {
          const dir = parts.slice(0, depth).join('/')
          if (!missing.has(dir) && !/^(apps|packages)$/.test(dir)) return `${dir}/**`
        }
        return file
      })
    ),
  ]
}

/** Task inputs, relative to `apps/sim` the way Turborepo reads them. */
function taskInputs(modules: string[]): string[] {
  const loadedTest = modules.find((file) => TEST_FILE.test(file))
  if (loadedTest) throw new Error(`The docs platform harness loads a test file: ${loadedTest}`)
  const workspaces = [
    'apps/sim',
    ...new Set(
      modules
        .filter((file) => file.startsWith('packages/'))
        .map((file) => file.split('/', 2).join('/'))
    ),
  ]
  const resolution = workspaces.flatMap((dir) =>
    ['package.json', 'tsconfig.json']
      .map((name) => `${dir}/${name}`)
      .filter((file) => existsSync(join(ROOT, file)))
  )
  // apps/sim's tsconfig extends the shared one, which sets how `@/` and packages resolve.
  const sharedConfig = repoFiles('packages/tsconfig')
  const globbed = [...modules, ...resolution].find((file) => /[[\]{}*?!]/.test(file))
  if (globbed) throw new Error(`Turborepo would read this input as a glob: ${globbed}`)
  const inputs = new Set([...modules, ...resolution, ...sharedConfig])
  const collapsed = collapse(inputs, repoFiles(...workspaces, 'packages/tsconfig'))
  // `bun` reads a bunfig beside the harness's working directory before loading any module.
  return [
    'bunfig.toml',
    ...collapsed
      .map((file) =>
        file.startsWith('apps/sim/') ? file.slice('apps/sim/'.length) : `$TURBO_ROOT$/${file}`
      )
      .sort(),
    ...TEST_INPUT_EXCLUSIONS,
  ]
}

function render(current: string, inputs: string[]): string {
  const task = new RegExp(`("${TASK}": \\{[^}]*?"inputs": )\\[[^\\]]*\\]`)
  if (!task.test(current)) throw new Error(`${TURBO_CONFIG} has no "${TASK}" inputs to replace`)
  const replaced = current.replace(
    task,
    (_match, head: string) => `${head}${JSON.stringify(inputs)}`
  )
  const formatted = spawnSync(localBin('biome'), ['format', '--stdin-file-path', TURBO_CONFIG], {
    cwd: ROOT,
    encoding: 'utf8',
    input: replaced,
  })
  if (formatted.status !== 0 || !formatted.stdout.trim()) {
    throw new Error(`Could not format ${TURBO_CONFIG}:\n${formatted.stderr || formatted.error}`)
  }
  return formatted.stdout
}

async function main() {
  const current = readFileSync(TURBO_CONFIG, 'utf8')
  const next = render(current, taskInputs(await harnessModules()))
  if (CHECK_MODE) {
    if (next !== current) {
      console.error(
        `✗ ${relative(ROOT, TURBO_CONFIG)} "${TASK}" inputs no longer match the modules the docs platform harness loads. Run: bun run generate:docs-platform-inputs`
      )
      process.exit(1)
    }
    console.log(`✓ "${TASK}" inputs match the docs platform harness`)
    return
  }
  if (next !== current) writeFileSync(TURBO_CONFIG, next)
  console.log(`Wrote "${TASK}" inputs to ${relative(ROOT, TURBO_CONFIG)}`)
}

await main()
