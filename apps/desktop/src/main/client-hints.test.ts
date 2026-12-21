import { describe, expect, it, vi } from 'vitest'

// client-hints reads @/main/navigation, which imports electron.
vi.mock('electron', () => import('@/test/electron-mock'))

import { lowEntropyClientHints } from '@/main/client-hints'

describe('lowEntropyClientHints', () => {
  // GREASE brands Chrome itself sent at these versions; an odd major puts Chromium first.
  it.each([
    ['124.0.6367.60', 'darwin', '"Not-A.Brand";v="99", "Chromium";v="124"', '"macOS"'],
    ['131.0.6778.86', 'win32', '"Chromium";v="131", "Not_A Brand";v="24"', '"Windows"'],
    ['150.0.7871.250', 'linux', '"Not;A=Brand";v="8", "Chromium";v="150"', '"Linux"'],
  ] as const)('matches Chromium %s on %s', (version, platform, brands, platformHint) => {
    expect(lowEntropyClientHints(version, platform)).toEqual({
      'sec-ch-ua': brands,
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': platformHint,
    })
  })
})
