import type { SlackInstallationPrincipal } from '@sim/auth/principal'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import {
  knowledgeAvailabilityMock,
  knowledgeAvailabilityMockFns,
} from '@sim/testing/mocks/knowledge-availability.mock'
import {
  slackSearchInstallationMock,
  slackSearchInstallationMockFns,
} from '@sim/testing/mocks/slack-search-installation.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  credential: vi.fn(),
  replacement: vi.fn(),
  appAvailable: vi.fn(),
}))
vi.mock('@/lib/credentials/slack-search-installation', () => slackSearchInstallationMock)
vi.mock('@/lib/slack-search/application/repository', () => ({
  loadSlackSearchCredential: hoisted.credential,
}))
vi.mock('@/lib/knowledge/access/availability', () => knowledgeAvailabilityMock)
vi.mock('@/lib/slack-search/shared-app', () => ({
  requireSlackSearchAppAvailable: hoisted.appAvailable,
}))
vi.mock('@/ee/slack-search/lib/shared-app', () => ({
  findSharedSlackSearchInstallation: hoisted.replacement,
}))

import {
  authorizeSlackSearchInstallation,
  authorizeSlackSearchRedirect,
} from '@/ee/slack-search/application/authorization'

const mocks = {
  ...hoisted,
  installation: slackSearchInstallationMockFns.mockFindSlackSearchInstallation,
}

const principal: SlackInstallationPrincipal = {
  kind: 'slack_installation',
  credentialId: 'cred1',
  credentialVersion: 'version1',
  appId: 'A1',
  teamId: 'T1',
  eventId: 'Ev1',
  receivedAt: new Date(),
}
const installation = {
  id: 'install1',
  organizationId: 'org1',
  credentialId: 'cred1',
  enabled: true,
  appId: 'A1',
  teamId: 'T1',
  credentialVersion: 'version1',
  revision: 'revision1',
}
beforeEach(() => {
  mocks.installation.mockResolvedValue(installation)
  mocks.credential.mockResolvedValue({ version: 'version1', botToken: 'secret' })
  knowledgeAvailabilityMockFns.mockRequireOrganizationSearchAvailable.mockResolvedValue(undefined)
  mocks.appAvailable.mockResolvedValue(undefined)
  mocks.replacement.mockResolvedValue(null)
})

describe('retired Slack bot handoff authorization', () => {
  const replacement = {
    ...installation,
    id: 'shared-install',
    credentialId: 'shared-credential',
    appId: 'ASHARED',
    credentialVersion: 'shared-version',
  }
  beforeEach(() => {
    mocks.installation.mockResolvedValue({ ...installation, enabled: false })
    mocks.credential.mockImplementation(async (id) =>
      id === replacement.credentialId
        ? { appKind: 'shared', version: replacement.credentialVersion }
        : { appKind: 'custom', version: 'version1', botToken: 'custom-token' }
    )
    mocks.replacement.mockResolvedValue(replacement)
  })

  it('authorizes only a handoff to the active shared installation for the same owner and team', async () => {
    await expect(authorizeSlackSearchInstallation(principal)).resolves.toBeNull()
    await expect(authorizeSlackSearchRedirect(principal)).resolves.toMatchObject({
      installation: { id: 'install1', enabled: false },
      replacement,
      secret: { botToken: 'custom-token' },
    })
    expect(mocks.replacement).toHaveBeenCalledWith('org1')
    expect(mocks.credential).toHaveBeenLastCalledWith('shared-credential', 'org1')
  })

  it.each([null, { ...installation, enabled: true }])(
    'ignores missing or active old bots: %j',
    async (current) => {
      mocks.installation.mockResolvedValue(current)
      await expect(authorizeSlackSearchRedirect(principal)).resolves.toBeNull()
      expect(mocks.replacement).not.toHaveBeenCalled()
    }
  )

  it.each([
    null,
    { ...replacement, organizationId: 'another-org' },
    { ...replacement, teamId: 'TOTHER' },
    { ...replacement, appId: 'A1' },
  ])('ignores unavailable or mismatched replacements: %j', async (target) => {
    mocks.replacement.mockResolvedValue(target)
    await expect(authorizeSlackSearchRedirect(principal)).resolves.toBeNull()
    expect(mocks.credential).toHaveBeenCalledTimes(1)
  })

  it('does not redirect a disabled shared app', async () => {
    mocks.credential.mockResolvedValue({ appKind: 'shared', version: 'version1' })
    await expect(authorizeSlackSearchRedirect(principal)).resolves.toBeNull()
    expect(mocks.replacement).not.toHaveBeenCalled()
  })

  it.each([{ teamId: 'TOTHER' }, { appId: 'AOTHER' }, { credentialVersion: 'stale' }])(
    'rejects forged installation identity: %j',
    async (change) => {
      await expect(authorizeSlackSearchRedirect({ ...principal, ...change })).rejects.toThrow(
        'binding'
      )
      expect(mocks.replacement).not.toHaveBeenCalled()
    }
  )

  it('rejects old queued work after the installation changes', async () => {
    await expect(
      authorizeSlackSearchRedirect(principal, { installationId: 'install1', revision: 'old' })
    ).rejects.toThrow('binding')
    expect(mocks.replacement).not.toHaveBeenCalled()
  })

  it('rejects revoked Search access and replacement credential rotation', async () => {
    knowledgeAvailabilityMockFns.mockRequireOrganizationSearchAvailable.mockRejectedValueOnce(
      new Error('Search disabled')
    )
    await expect(authorizeSlackSearchRedirect(principal)).rejects.toThrow('Search disabled')
    expect(mocks.credential).not.toHaveBeenCalled()
    mocks.credential.mockResolvedValueOnce({ appKind: 'custom', version: 'version1' })
    mocks.credential.mockResolvedValueOnce({ appKind: 'shared', version: 'rotated' })
    await expect(authorizeSlackSearchRedirect(principal)).rejects.toThrow('revalidation')
  })
})
describe('Slack Search installation authorization', () => {
  it('rejects human principals before protected lookup', async () => {
    await expect(
      authorizeSlackSearchInstallation(createSessionPrincipal({ userId: 'u1', sessionId: 's1' }))
    ).rejects.toThrow('authority')
    expect(mocks.installation).not.toHaveBeenCalled()
  })
  it.each([{ appId: 'A2' }, { teamId: 'T2' }, { credentialVersion: 'new-version' }])(
    'refuses an authenticated delivery for a different binding',
    async (change) => {
      await expect(authorizeSlackSearchInstallation({ ...principal, ...change })).rejects.toThrow(
        'binding'
      )
      expect(mocks.credential).not.toHaveBeenCalled()
    }
  )
  it('rejects the next lifecycle check when the organization loses shared app access', async () => {
    await expect(authorizeSlackSearchInstallation(principal)).resolves.toMatchObject({
      installation,
    })
    mocks.credential.mockClear()
    mocks.appAvailable.mockRejectedValueOnce(new Error('unavailable'))
    await expect(
      authorizeSlackSearchInstallation(principal, {
        installationId: installation.id,
        revision: installation.revision,
      })
    ).rejects.toThrow('unavailable')
    expect(mocks.appAvailable).toHaveBeenLastCalledWith('A1', 'org1')
    expect(mocks.credential).not.toHaveBeenCalled()
  })
  it.each([null, { ...installation, enabled: false }])(
    'does no work for removed or disabled installations',
    async (current) => {
      mocks.installation.mockResolvedValue(current)
      await expect(authorizeSlackSearchInstallation(principal)).resolves.toBeNull()
      expect(mocks.credential).not.toHaveBeenCalled()
    }
  )
  it('invalidates jobs queued before a disable/re-enable cycle', async () => {
    await expect(
      authorizeSlackSearchInstallation(principal, {
        installationId: 'install1',
        revision: 'old-revision',
      })
    ).rejects.toThrow('binding')
  })
  it('rejects rotated credentials until they are revalidated', async () => {
    mocks.credential.mockResolvedValue({ version: 'version2' })
    await expect(authorizeSlackSearchInstallation(principal)).rejects.toThrow('revalidation')
  })
  it('fails closed on feature withdrawal or infrastructure failure', async () => {
    knowledgeAvailabilityMockFns.mockRequireOrganizationSearchAvailable.mockRejectedValue(
      new Error('unavailable')
    )
    await expect(authorizeSlackSearchInstallation(principal)).rejects.toThrow('unavailable')
    expect(mocks.credential).not.toHaveBeenCalled()
  })
})
