import { globSync, readFileSync } from 'node:fs'
import path from 'path'
import react from '@vitejs/plugin-react'
import { configDefaults, defineConfig, mergeConfig } from 'vitest/config'
import sharedConfig, {
  durationBalancedSequencer,
  FileDurationReporter,
  integrationTestConfig,
} from '../../vitest.shared'

const nextEnv = require('@next/env')
const { loadEnvConfig } = nextEnv.default || nextEnv

/**
 * Three modes over one alias/plugin setup:
 * - default: unit tests (`*.test.ts(x)`) with the global mocks in `vitest.setup.ts`.
 * - `--mode integration`: real-infrastructure suites (`*.integration.ts`) against the disposable
 *   PostgreSQL in `TEST_DATABASE_URL` (and Redis in `TEST_REDIS_URL`), files in parallel with a
 *   database clone per worker, and a JSON report in `test-results/integration.json`.
 * - `--mode live`: opt-in `*.live.test.ts` acceptance runs against provider APIs, hosted sandboxes,
 *   local runtimes, or sibling checkouts that CI does not provision. Never collected otherwise.
 */
const UNIT_TESTS = '**/*.test.{ts,tsx}'

/**
 * Splits `--shard` runs by each file's measured seconds in `vitest.unit-durations.json` (refreshed
 * by `scripts/update-unit-durations.ts`); a file without a weight counts as the median measured
 * file. Within a shard the few files of five seconds or more start first, longest first, so none is
 * left running alone at the end, and the rest start in a seeded random order.
 */
const UnitSequencer = durationBalancedSequencer({
  durationsFile: 'apps/sim/vitest.unit-durations.json',
  refreshScript: 'scripts/update-unit-durations.ts',
  shuffle: true,
  leadSeconds: 5,
  minimumSeconds: 0.05,
})
const LIVE_TESTS = '**/*.live.test.ts'

/**
 * Unit test files that declare `@vitest-environment jsdom`. Vitest builds a worker's environment
 * once, so in a reused worker every file shares one `window`: mounted nodes, `history` entries
 * and patches, `navigator` overrides and DOM prototype stubs would carry into the next file, and
 * none of that is a global the runner can put back. These files keep a fresh worker each.
 */
function domTestFiles(): string[] {
  return globSync(UNIT_TESTS, { exclude: ['**/node_modules/**', LIVE_TESTS] }).filter((file) =>
    /@vitest-environment\s+jsdom\b/.test(readFileSync(file, 'utf8').slice(0, 2048))
  )
}

export default defineConfig(({ mode }) => {
  const integration = mode === 'integration'
  const live = mode === 'live'
  if (!integration) loadEnvConfig(process.cwd())
  return mergeConfig(
    integration ? mergeConfig(sharedConfig, integrationTestConfig) : sharedConfig,
    {
      plugins: [react()],
      /**
       * Skip PostCSS entirely. Loading the Tailwind config for a `.module.css`
       * import costs ~150ms per test file that reaches an emcn component, and no
       * test reads real CSS.
       */
      css: { postcss: {} },
      test: {
        css: false,
        ...((integration || live) && {
          include: [integration ? '**/*.integration.ts' : LIVE_TESTS],
        }),
        setupFiles: integration ? ['./vitest.integration.setup.ts'] : ['./vitest.setup.ts'],
        pool: 'threads',
        /**
         * Unit runs reuse each worker across files but still evaluate every source module and
         * reset app globals per file (see `vitest.runner.ts`), so `vi.mock` stays per-file while
         * `node_modules` imports and the worker spawn are paid once per worker. jsdom files are
         * the exception (see `domTestFiles`). Files run in a random order (`UnitSequencer`), so
         * anything one file still leaks into the next in its worker fails a run instead of hiding
         * behind a fixed neighbour; rerun a failure with `--sequence.seed=<seed>` from the line
         * naming the seed.
         */
        ...(!integration &&
          !live && {
            sequence: { sequencer: UnitSequencer },
            /** CI sets the path so each shard uploads its per-file seconds for the next refresh. */
            ...(process.env.UNIT_DURATIONS_REPORT_PATH && {
              reporters: [
                ...configDefaults.reporters,
                new FileDurationReporter(process.env.UNIT_DURATIONS_REPORT_PATH),
              ],
            }),
            projects: (() => {
              const dom = domTestFiles()
              return [
                {
                  extends: true,
                  test: {
                    name: 'unit',
                    include: [UNIT_TESTS],
                    exclude: [LIVE_TESTS, ...dom],
                    isolate: false,
                    runner: './vitest.runner.ts',
                  },
                },
                { extends: true, test: { name: 'dom', include: dom } },
              ]
            })(),
          }),
        maxConcurrency: 10,
        ...(!integration && { testTimeout: 10000, hookTimeout: 10000 }),
      },
      resolve: {
        tsconfigPaths: true,
        alias: [
          {
            find: '@sim/db',
            replacement: path.resolve(__dirname, '../../packages/db'),
          },
          {
            find: '@sim/logger',
            replacement: path.resolve(__dirname, '../../packages/logger/src'),
          },
          {
            find: '@/stores/execution/store',
            replacement: path.resolve(__dirname, 'stores/execution/store.ts'),
          },
          {
            find: '@/blocks/types',
            replacement: path.resolve(__dirname, 'blocks/types.ts'),
          },
          {
            find: '@/serializer/types',
            replacement: path.resolve(__dirname, 'serializer/types.ts'),
          },
          { find: '@/lib', replacement: path.resolve(__dirname, 'lib') },
          { find: '@/stores', replacement: path.resolve(__dirname, 'stores') },
          {
            find: '@/components',
            replacement: path.resolve(__dirname, 'components'),
          },
          { find: '@/app', replacement: path.resolve(__dirname, 'app') },
          { find: '@/api', replacement: path.resolve(__dirname, 'app/api') },
          {
            find: '@/executor',
            replacement: path.resolve(__dirname, 'executor'),
          },
          {
            find: '@/providers',
            replacement: path.resolve(__dirname, 'providers'),
          },
          { find: '@/tools', replacement: path.resolve(__dirname, 'tools') },
          { find: '@/blocks', replacement: path.resolve(__dirname, 'blocks') },
          {
            find: '@/serializer',
            replacement: path.resolve(__dirname, 'serializer'),
          },
          { find: '@', replacement: path.resolve(__dirname) },
        ],
      },
    }
  )
})
