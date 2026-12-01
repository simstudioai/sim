import path from 'path'
import blacksmith from '@useblacksmith/vitest'
import react from '@vitejs/plugin-react'
import { defineConfig, mergeConfig } from 'vitest/config'
import sharedConfig, { integrationTestConfig } from '../../vitest.shared'

const nextEnv = require('@next/env')
const { loadEnvConfig } = nextEnv.default || nextEnv

/**
 * Three modes over one alias/plugin setup:
 * - default: unit tests (`*.test.ts(x)`) with the global mocks in `vitest.setup.ts`.
 * - `--mode integration`: real-infrastructure suites (`*.integration.ts`) against the disposable
 *   PostgreSQL in `TEST_DATABASE_URL` (and Redis in `TEST_REDIS_URL`), run one file at a time, with
 *   a JSON report in `test-results/integration.json`.
 * - `--mode live`: opt-in `*.live.test.ts` acceptance runs against provider APIs, hosted sandboxes,
 *   local runtimes, or sibling checkouts that CI does not provision. Never collected otherwise.
 */
export default defineConfig(({ mode }) => {
  const integration = mode === 'integration'
  const live = mode === 'live'
  if (!integration) loadEnvConfig(process.cwd())
  /**
   * Test selection on trial: in CI the unit run records what each test file loads and logs how
   * many files a selecting run would have skipped, while still running every test. Shadow mode
   * changes nothing about what runs; selection is a separate decision once the logs show it
   * never skips a test a change could break.
   */
  const recordTestSelection = mode === 'test' && process.env.GITHUB_ACTIONS === 'true'

  return mergeConfig(
    integration ? mergeConfig(sharedConfig, integrationTestConfig) : sharedConfig,
    {
      plugins: [react(), ...(recordTestSelection ? [blacksmith({ shadow: true })] : [])],
      /**
       * Skip PostCSS entirely. Loading the Tailwind config for a `.module.css`
       * import costs ~150ms per test file that reaches an emcn component, and no
       * test reads real CSS.
       */
      css: { postcss: {} },
      test: {
        css: false,
        include: integration
          ? ['**/*.integration.ts']
          : live
            ? ['**/*.live.test.ts']
            : ['**/*.test.{ts,tsx}'],
        exclude: integration || live ? [] : ['**/*.live.test.ts'],
        setupFiles: integration ? ['./vitest.integration.setup.ts'] : ['./vitest.setup.ts'],
        pool: 'threads',
        fileParallelism: !integration,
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
