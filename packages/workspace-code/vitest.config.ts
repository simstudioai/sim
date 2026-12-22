import { defineConfig, mergeConfig } from 'vitest/config'
import sharedConfig from '../../vitest.shared'

export default mergeConfig(
  sharedConfig,
  defineConfig({
    test: {
      include: ['src/**/*.test.ts'],
      /** The linear-time checks outlast the 5 s default when CI runs every package at once. */
      testTimeout: 30_000,
    },
  })
)
