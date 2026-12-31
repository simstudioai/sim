import { resolve } from 'node:path'
import { defineConfig, mergeConfig } from 'vitest/config'
import sharedConfig from '../../vitest.shared'

const WINDOWS_SHELLS = 'src/main/terminal/windows-shells.test.ts'

export default mergeConfig(
  sharedConfig,
  defineConfig({
    test: {
      setupFiles: ['src/test/setup.ts'],
      // These suites drive subsystems Windows builds do not ship (tmux, the macOS computer-use
      // helper, the Chromium profile readers behind browser import); see
      // src/shared/platform-features.ts.
      exclude: [
        '**/e2e/**',
        ...(process.platform === 'win32'
          ? [
              'src/main/terminal/tmux.test.ts',
              'src/main/computer-use/native-client.test.ts',
              'src/main/browser-import/chromium-*.test.ts',
            ]
          : []),
      ],
      testTimeout: 10000,
      projects: [
        {
          extends: true,
          test: {
            name: 'unit',
            include: ['src/**/*.test.ts'],
            exclude: [WINDOWS_SHELLS],
            pool: 'threads',
          },
        },
        {
          // A process of its own, as in the app: in a worker thread Node closes node-pty's console
          // input a second time as the thread exits, by when the descriptor can be another file's.
          extends: true,
          test: { name: 'windows-shells', include: [WINDOWS_SHELLS], pool: 'forks' },
        },
      ],
    },
    resolve: {
      alias: {
        '@sim/logger': resolve(__dirname, '../../packages/logger/src'),
        '@sim/security': resolve(__dirname, '../../packages/security/src'),
        '@sim/utils': resolve(__dirname, '../../packages/utils/src'),
        '@': resolve(__dirname, 'src'),
      },
    },
  })
)
