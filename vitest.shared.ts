import { existsSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { compareStrings } from '@sim/utils/string'
import { configDefaults, defineConfig } from 'vitest/config'
import {
  BaseSequencer,
  type Reporter,
  type TestModule,
  type TestSpecification,
  type Vitest,
} from 'vitest/node'
import { type FileWeightOptions, partitionFiles, weighFiles } from './scripts/duration-shards'

/**
 * The one Vitest base every workspace config extends with `mergeConfig`.
 *
 * Every test starts from pristine state, so tests never call `vi.restoreAllMocks()`,
 * `vi.unstubAllEnvs()`, `vi.unstubAllGlobals()`, or `vi.clearAllMocks()` in hooks. Vitest applies
 * these before each test, ahead of its `beforeEach` hooks: create a `vi.spyOn` spy, `vi.stubEnv`,
 * or `vi.stubGlobal` in `beforeEach` or in the test itself — one made at module scope or in
 * `beforeAll` is undone before the first test runs. `globals` stays at its `false` default: every
 * test file imports its APIs from `vitest`.
 *
 * Lives at the repository root so each workspace imports it by path, with no package dependency.
 */
export default defineConfig({
  test: {
    fsModuleCache: true,
    exclude: [...configDefaults.exclude, '**/dist/**'],
    clearMocks: true,
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
  },
})

/**
 * The committed weights, or none when the file is absent. A file that does not parse stops the run
 * with the fix in the message rather than a bare SyntaxError.
 */
function readDurations(file: string, refreshScript: string): Record<string, unknown> {
  if (!existsSync(file)) return {}
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`${file} is not valid JSON. Regenerate it with ${refreshScript}.`, {
      cause: error,
    })
  }
}

function findRepoRoot(from: string): string {
  let dir = from
  while (!existsSync(path.join(dir, 'bun.lock'))) {
    const parent = path.dirname(dir)
    if (parent === dir) throw new Error(`No bun.lock above ${from}`)
    dir = parent
  }
  return dir
}

/** A test file's key in a weights file: its path from the repository root, with `/` separators. */
function repoKey(root: string, moduleId: string): string {
  return path.relative(root, moduleId).split(path.sep).join('/')
}

/** Seeded Fisher-Yates (mulberry32), so `--sequence.seed=<seed>` replays a run's file order. */
function shuffleWithSeed<T>(items: readonly T[], seed: number): T[] {
  const shuffled = [...items]
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
  for (let index = shuffled.length - 1; index > 0; index--) {
    const swap = Math.floor(next() * (index + 1))
    ;[shuffled[index], shuffled[swap]] = [shuffled[swap], shuffled[index]]
  }
  return shuffled
}

interface DurationBalancedSequencerOptions extends FileWeightOptions {
  /** The committed per-file seconds, relative to the repository root. */
  durationsFile: string
  /** The script that regenerates `durationsFile`, named when the file does not parse. */
  refreshScript: string
  /**
   * Shuffle the start order by `sequence.seed`, printed before the files run, so anything one file
   * leaks into the next fails a run instead of hiding behind a fixed neighbour. Without it every
   * file starts longest first.
   */
  shuffle: boolean
  /**
   * With `shuffle`, files weighing at least this many seconds still start first, longest first:
   * workers pull files in order, so a long file drawn late would run alone after the rest finish.
   */
  leadSeconds?: number
}

/**
 * Builds a sequencer that splits `--shard` runs by measured duration instead of by file count.
 *
 * Vitest's own shard() sorts files by path hash and hands each shard an equal number of them, so
 * one long suite can land beside dozens of others and set the slowest shard. This packs files
 * greedily, longest first, into the currently lightest shard (`partitionFiles`), using the
 * per-file seconds committed in `durationsFile`.
 *
 * Every shard computes the full partition from the same file list and the same committed weights,
 * with ties broken by path and then by lowest shard index, so the shards are disjoint and together
 * cover every file. A file listed under several projects stays whole. A stale or missing weight
 * only costs balance, never coverage.
 */
export function durationBalancedSequencer({
  durationsFile,
  refreshScript,
  shuffle,
  leadSeconds = Number.POSITIVE_INFINITY,
  ...weightOptions
}: DurationBalancedSequencerOptions): typeof BaseSequencer {
  return class DurationBalancedSequencer extends BaseSequencer {
    /** The specs under each repository path, and the committed weights. */
    private load(files: TestSpecification[]) {
      const root = findRepoRoot(this.ctx.config.root)
      const specs = new Map<string, TestSpecification[]>()
      for (const spec of files) {
        const key = repoKey(root, spec.moduleId)
        specs.set(key, [...(specs.get(key) ?? []), spec])
      }
      return { specs, durations: readDurations(path.join(root, durationsFile), refreshScript) }
    }

    override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
      const { index, count } = this.ctx.config.shard ?? { index: 1, count: 1 }
      const { specs, durations } = this.load(files)
      const shards = partitionFiles([...specs.keys()], durations, count, weightOptions)
      return shards[index - 1].flatMap((key) => specs.get(key) ?? [])
    }

    override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
      const { specs, durations } = this.load(files)
      const keys = [...specs.keys()]
      const weights = weighFiles(keys, durations, weightOptions)
      const weight = (key: string) => weights.get(key) ?? 0
      const longestFirst = (selected: string[]) =>
        selected
          .sort((a, b) => weight(b) - weight(a) || compareStrings(a, b))
          .flatMap((key) => specs.get(key) ?? [])
      if (!shuffle) return longestFirst(keys)
      const { seed } = this.ctx.config.sequence
      this.ctx.logger.log(`Running test files in a random order with seed "${seed}"`)
      const lead = keys.filter((key) => weight(key) >= leadSeconds)
      const rest = keys.filter((key) => weight(key) < leadSeconds)
      return [
        ...longestFirst(lead),
        ...shuffleWithSeed(rest, seed).flatMap((key) => specs.get(key) ?? []),
      ]
    }
  }
}

/**
 * Writes each test file's own seconds to `outputFile` as `{ "<repo path>": seconds }`, the input
 * `scripts/update-unit-durations.ts` averages into committed weights. A file's seconds are its
 * whole cost in its worker: environment setup, harness preparation, import and collection, the
 * setup files, then its tests and hooks.
 */
export class FileDurationReporter implements Reporter {
  private root = ''

  constructor(private readonly outputFile: string) {}

  onInit(vitest: Vitest) {
    this.root = findRepoRoot(vitest.config.root)
  }

  async onTestRunEnd(testModules: ReadonlyArray<TestModule>) {
    const seconds = testModules.map((testModule) => {
      const diagnostic = testModule.diagnostic()
      const milliseconds =
        diagnostic.environmentSetupDuration +
        diagnostic.prepareDuration +
        diagnostic.collectDuration +
        diagnostic.setupDuration +
        diagnostic.duration
      return [repoKey(this.root, testModule.moduleId), Math.round(milliseconds) / 1000] as const
    })
    const sorted = Object.fromEntries(seconds.sort(([a], [b]) => compareStrings(a, b)))
    await mkdir(path.dirname(this.outputFile), { recursive: true })
    await writeFile(this.outputFile, `${JSON.stringify(sorted, null, 2)}\n`)
  }
}

/** Integration files run in parallel workers, longest first, with the shards balanced by weight. */
const IntegrationSequencer = durationBalancedSequencer({
  durationsFile: 'vitest.integration-durations.json',
  refreshScript: 'scripts/update-integration-durations.ts',
  shuffle: false,
  // About the median measured file; the floor is what a file that skips every test still pays.
  unknownSeconds: 6,
  minimumSeconds: 1,
})

/**
 * Integration workers per run: one per core, up to the largest CI runner's eight. Each worker
 * holds its own database clone, Redis database (`TEST_REDIS_URL`'s index and the seven above it),
 * and connection pools, so the cap also bounds those on a many-core laptop.
 */
const MAX_INTEGRATION_WORKERS = 8

/**
 * Overrides for a workspace's `--mode integration` run against real PostgreSQL and Redis.
 *
 * Files run in parallel, each worker against its own clone of the provisioned database
 * (`packages/db/testing/worker-databases.ts`) and its own Redis database. Integration suites build
 * their fixtures once per file — they stub `fetch`, spy on collaborators, and stub env in
 * `beforeAll` — so the per-test restore and unstub is off here. Each run writes a JSON report to
 * `test-results/integration.json` for CI to upload.
 */
export const integrationTestConfig = defineConfig({
  test: {
    restoreMocks: false,
    unstubEnvs: false,
    unstubGlobals: false,
    globalSetup: [path.join(import.meta.dirname, 'packages/db/testing/worker-databases.ts')],
    fileParallelism: true,
    maxWorkers: Math.min(availableParallelism(), MAX_INTEGRATION_WORKERS),
    testTimeout: 30_000,
    hookTimeout: 30_000,
    reporters: ['default', 'json'],
    outputFile: { json: process.env.INTEGRATION_REPORT_PATH ?? 'test-results/integration.json' },
    sequence: { sequencer: IntegrationSequencer },
  },
})
