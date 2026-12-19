/**
 * @vitest-environment node
 */
import { flushMacrotask } from '@sim/testing/helpers/async'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResolvedLiveAccount } from '@/lib/sim-search/live/accounts'
import type { DocumentLink } from '@/lib/sim-search/live/links'

const { adminVerify, projectLookup } = vi.hoisted(() => ({
  adminVerify: vi.fn(),
  projectLookup: vi.fn(),
}))

vi.mock('@/lib/sim-search/live/provider-rollout', () => ({
  isSearchProviderEnabled: vi.fn(async () => true),
}))
vi.mock('@/lib/sim-search/live/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/sim-search/live/http')>()),
  createNativeClient: () => ({ json: projectLookup }),
}))
vi.mock('@/lib/sim-search/live/gitlab-admin', () => ({
  createAdminGitLabSession: vi.fn(async () => ({ verify: adminVerify })),
}))

import { openLiveAccountSession } from '@/lib/sim-search/live/account-session'
import { NativeSearchError } from '@/lib/sim-search/live/http'

const fileLink: DocumentLink = {
  provider: 'gitlab',
  host: 'gitlab.example.com',
  repository: 'private-group/private-project',
  blob: ['feature', 'src', 'a.ts'],
}

async function adminSession() {
  return openLiveAccountSession({
    owner: { organizationId: 'org-1' },
    userId: 'member-1',
    resolved: {
      account: {
        id: 'gitlab-source:s1',
        provider: 'gitlab',
        providerId: 'gitlab',
        displayName: 'GitLab',
        type: 'admin_source',
        scopes: [],
      },
      accessToken: 'admin-token',
      origin: 'https://gitlab.example.com',
      adminSource: { id: 's1', config: {} },
      combined: undefined,
    } satisfies ResolvedLiveAccount,
    policies: {},
    signal: new AbortController().signal,
  })
}

describe('administrator GitLab link location', () => {
  beforeEach(() => {
    projectLookup.mockResolvedValue({ id: 7, default_branch: 'release-2026' })
  })

  it('does not name the branch of a project the administrator token sees', async () => {
    adminVerify.mockResolvedValue(false)
    const session = await adminSession()
    await expect(session.locate(fileLink)).resolves.toBeUndefined()
  })

  it('locates a default-branch file only once the reader may open it', async () => {
    adminVerify.mockResolvedValue(false)
    const session = await adminSession()
    await expect(
      session.locate({ ...fileLink, blob: ['release-2026', 'src', 'a.ts'] })
    ).resolves.toBeUndefined()

    adminVerify.mockResolvedValue(true)
    await expect(
      session.locate({ ...fileLink, blob: ['release-2026', 'src', 'a.ts'] })
    ).resolves.toMatchObject({ id: 'src/a.ts', container: '7', kind: 'code' })
  })

  it('still reports a GitLab outage instead of calling the link unreachable', async () => {
    projectLookup.mockRejectedValue(
      new NativeSearchError('unavailable', 'GitLab is unavailable.', undefined, 503)
    )
    const session = await adminSession()
    await expect(session.locate(fileLink)).rejects.toThrow('GitLab is unavailable.')
  })

  it('reads a project the administrator token is forbidden from as unreachable', async () => {
    projectLookup.mockRejectedValue(
      new NativeSearchError('reconnect', 'The provider denied access.', undefined, 403)
    )
    const session = await adminSession()
    await expect(session.locate(fileLink)).resolves.toBeUndefined()
  })
})

describe('a Slack search that names the member among contributors', () => {
  const slackSession = () =>
    openLiveAccountSession({
      owner: { workspaceId: 'workspace-1' },
      userId: 'member-1',
      resolved: {
        account: {
          id: 'slack-1',
          provider: 'slack',
          providerId: 'slack',
          displayName: 'Slack',
          type: 'oauth',
          scopes: [],
        },
        accessToken: 'member-token',
      } satisfies ResolvedLiveAccount,
      policies: {},
      signal: new AbortController().signal,
    })
  const search = { query: 'launch', limit: 5, scopes: ['search:read.public'], contributors: true }

  it("looks up the member's Slack user while the search is still running", async () => {
    const found = createDeferred<unknown>()
    projectLookup.mockImplementation(async (path: string) =>
      path === '/api/auth.test' ? { ok: true, user_id: 'U123' } : found.promise
    )
    const session = await slackSession()
    const page = session.search(search)
    await flushMacrotask()
    expect(projectLookup).toHaveBeenCalledWith('/api/auth.test', expect.anything())
    found.resolve({ ok: true, results: { messages: [] } })
    await expect(page).resolves.toMatchObject({ documents: [], selfUserId: 'U123' })
  })

  it('reports the search failure even when the user lookup also fails', async () => {
    projectLookup.mockImplementation(async (path: string) => {
      if (path === '/api/auth.test') throw new NativeSearchError('unavailable', 'auth.test failed')
      await flushMacrotask()
      throw new NativeSearchError('rate_limited', 'Provider rate limit reached.')
    })
    const session = await slackSession()
    await expect(session.search(search)).rejects.toThrow('Provider rate limit reached.')
  })
})
