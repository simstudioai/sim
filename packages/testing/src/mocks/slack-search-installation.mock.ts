import { vi } from 'vitest'

/**
 * Controllable mock functions for `@/lib/credentials/slack-search-installation`.
 *
 * Default: `mockFindSlackSearchInstallation` resolves `null` (the credential backs no Slack search
 * installation).
 *
 * @example
 * ```ts
 * import { slackSearchInstallationMockFns } from '@sim/testing/mocks/slack-search-installation.mock'
 *
 * slackSearchInstallationMockFns.mockFindSlackSearchInstallation.mockResolvedValue(installation)
 * ```
 */
export const slackSearchInstallationMockFns = {
  mockFindSlackSearchInstallation: vi.fn(async (_credentialId: string): Promise<unknown> => null),
}

/**
 * Static mock module for `@/lib/credentials/slack-search-installation`.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/credentials/slack-search-installation', () => slackSearchInstallationMock)
 * ```
 */
export const slackSearchInstallationMock = {
  findSlackSearchInstallation: slackSearchInstallationMockFns.mockFindSlackSearchInstallation,
}
