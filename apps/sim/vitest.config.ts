import { globSync, readFileSync } from 'node:fs'
import path from 'path'
import react from '@vitejs/plugin-react'
import { defineConfig, mergeConfig } from 'vitest/config'
import sharedConfig, { integrationTestConfig } from '../../vitest.shared'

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

export default defineConfig(async ({ mode }) => {
  const integration = mode === 'integration'
  const live = mode === 'live'
  if (!integration) loadEnvConfig(process.cwd())
  /**
   * Test selection for the CI unit run only (`RECORD_TEST_SELECTION`, set by the checks workflow's
   * test step). The plugin records which modules and files each test file loads; with
   * `TEST_SELECTION=affected` (pull requests) a run executes only the test files whose recorded
   * dependencies changed, plus any no passing run has vouched for. Every other run, including
   * the merge queue's, runs and records every test, so nothing reaches staging untested. It does
   * change how tests run: each worker gets wrapped `fs`, `child_process` and `worker_threads`, a
   * resolve hook, and an `afterAll`/`process.on('exit')` that writes the record, so a test that
   * replaces `process` or leaves a throwing spy on `fs` fails here and not locally.
   */
  const testSelection =
    mode === 'test' && process.env.RECORD_TEST_SELECTION === 'true'
      ? [
          (await import('@useblacksmith/vitest')).default({
            runAllTests: process.env.TEST_SELECTION !== 'affected',
          }),
        ]
      : []

  return mergeConfig(
    integration ? mergeConfig(sharedConfig, integrationTestConfig) : sharedConfig,
    {
      plugins: [react(), ...testSelection],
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
         * the exception (see `domTestFiles`). Files run in a random order, so anything one file
         * still leaks into the next in its worker fails a run instead of hiding behind a fixed
         * neighbour; rerun a failure with `--sequence.seed=<seed>` from the run header.
         */
        ...(!integration &&
          !live && {
            sequence: { shuffle: { files: true, tests: false } },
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
