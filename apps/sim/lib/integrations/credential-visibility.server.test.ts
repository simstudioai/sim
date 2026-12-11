import {
  integrationsAvailabilityMock,
  integrationsAvailabilityMockFns,
} from '@sim/testing/mocks/integrations-availability.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IntegrationAvailability } from '@/lib/integrations/availability'
import type { OAuthServiceMetadata } from '@/lib/oauth/types'

vi.mock('@/lib/integrations/availability.server', () => integrationsAvailabilityMock)

import { INTEGRATION_METADATA } from '@sim/deployment-config/integration-metadata'
import { resolveIntegrationAvailability } from '@/lib/integrations/availability'
import { createIntegrationCredentialVisibility } from '@/lib/integrations/credential-visibility.server'
import { getAllOAuthServices } from '@/lib/oauth/utils'
import { getBlock, getBlockRegistry } from '@/blocks/registry'

const getBlockMock = vi.mocked(getBlock)
const getBlockRegistryMock = vi.mocked(getBlockRegistry)
const getIntegrationAvailabilityMock =
  integrationsAvailabilityMockFns.mockGetIntegrationAvailability

const SERVICES: readonly OAuthServiceMetadata[] = [
  {
    serviceId: 'notion',
    providerId: 'notion',
    serviceAccountProviderId: 'notion-service-account',
    name: 'Notion',
    description: 'Notion workspace',
    baseProvider: 'notion',
    authType: 'oauth',
  },
  {
    serviceId: 'slack',
    providerId: 'slack',
    serviceAccountProviderId: 'slack-custom-bot',
    name: 'Slack',
    description: 'Slack workspace',
    baseProvider: 'slack',
    authType: 'oauth',
  },
]

function availability(
  type: string,
  state: IntegrationAvailability['state'],
  options: Pick<IntegrationAvailability, 'oauthAvailable' | 'serviceAccountAvailable'>
): IntegrationAvailability {
  return {
    type,
    slug: type,
    name: type,
    state,
    missingFields: [],
    ...options,
  }
}

describe('integration credential visibility', () => {
  beforeEach(() => {
    getBlockMock.mockImplementation((type: string) => ({ type }) as never)
    getIntegrationAvailabilityMock.mockReturnValue([
      availability('notion_v2', 'limited', {
        oauthAvailable: false,
        serviceAccountAvailable: true,
      }),
      availability('slack_v2', 'limited', {
        oauthAvailable: false,
        serviceAccountAvailable: true,
      }),
    ])
  })

  it.each([
    {
      serviceId: 'coda',
      providerId: 'coda-service-account',
      blockType: 'coda',
      name: 'Coda',
    },
    {
      serviceId: 'claude-platform',
      providerId: 'claude-platform-service-account',
      blockType: 'managed_agent',
      name: 'Claude Platform',
    },
  ])(
    'exposes $name token credentials without OAuth while honoring integration policy and visibility',
    ({ serviceId, providerId, blockType, name }) => {
      const catalog = resolveIntegrationAvailability({})
      expect(catalog.find((entry) => entry.type === blockType)).toMatchObject({
        state: 'ready',
        oauthAvailable: false,
        serviceAccountAvailable: true,
      })
      getIntegrationAvailabilityMock.mockReturnValue(catalog)
      const service: OAuthServiceMetadata = {
        serviceId,
        providerId: serviceId,
        serviceAccountProviderId: providerId,
        authType: 'service_account',
        name,
        description: `${name} token`,
        baseProvider: serviceId,
      }
      const identity = { providerId, type: 'service_account' } as const
      const visibility = (allowed: ReadonlySet<string> | null, disabled: boolean) =>
        createIntegrationCredentialVisibility({
          allowedIntegrationTypes: allowed,
          oauthServices: [service],
          blockVisibility: {
            revealed: new Set(),
            previewTagged: new Set(),
            disabled: new Set(disabled ? [blockType] : []),
          },
        })
      expect(visibility(new Set([blockType]), false).isCredentialVisible(identity)).toBe(true)
      expect(visibility(new Set(['slack_v2']), false).isCredentialVisible(identity)).toBe(false)
      expect(visibility(null, true).isCredentialVisible(identity)).toBe(false)
      getBlockMock.mockReturnValue({ type: blockType, preview: true } as never)
      expect(visibility(null, false).isCredentialVisible(identity)).toBe(false)
    }
  )

  it('exposes the credential of every catalog block whose picker takes a service account only', () => {
    // The CLI and the agent create a service-account credential only when this
    // answers true, so a block missing from the catalog's service mapping cannot be
    // set up anywhere but its own picker.
    getIntegrationAvailabilityMock.mockReturnValue([...resolveIntegrationAvailability({})])
    const services = getAllOAuthServices()
    const visibility = createIntegrationCredentialVisibility({
      allowedIntegrationTypes: null,
      blockVisibility: null,
      oauthServices: services,
    })
    const serviceAccountOnly = INTEGRATION_METADATA.flatMap((integration) => {
      const service = services.find((entry) => entry.serviceId === integration.oauthServiceId)
      return service?.authType === 'service_account' && service.serviceAccountProviderId
        ? [service.serviceAccountProviderId]
        : []
    })
    expect(serviceAccountOnly).toContain('monaco-service-account')
    const hidden = serviceAccountOnly.filter(
      (providerId) => !visibility.isCredentialVisible({ providerId, type: 'service_account' })
    )
    expect(hidden).toEqual([])
  })

  it('applies the integration allowlist to OAuth and service-account credentials', () => {
    const visibility = createIntegrationCredentialVisibility({
      allowedIntegrationTypes: new Set(['slack_v2']),
      blockVisibility: null,
      oauthServices: SERVICES,
    })

    expect(visibility.isCredentialVisible({ providerId: 'notion', type: 'oauth' })).toBe(false)
    expect(
      visibility.isCredentialVisible({
        providerId: 'notion-service-account',
        type: 'service_account',
      })
    ).toBe(false)
  })

  it('keeps an independent service-account fallback when OAuth is unavailable', () => {
    const visibility = createIntegrationCredentialVisibility({
      allowedIntegrationTypes: new Set(['notion_v2']),
      blockVisibility: null,
      oauthServices: SERVICES,
    })

    expect(visibility.isCredentialVisible({ providerId: 'notion', type: 'oauth' })).toBe(false)
    expect(
      visibility.isCredentialVisible({
        providerId: 'notion-service-account',
        type: 'service_account',
      })
    ).toBe(true)
  })

  it.each(['unavailable', 'misconfigured'] as const)(
    'allows enrolled OAuth with its own app when deployment OAuth is %s',
    (state) => {
      getIntegrationAvailabilityMock.mockReturnValue([
        availability('slack_v2', state, {
          oauthAvailable: false,
          serviceAccountAvailable: false,
        }),
      ])
      const visibility = createIntegrationCredentialVisibility({
        allowedIntegrationTypes: new Set(['slack_v2']),
        blockVisibility: null,
        oauthServices: SERVICES,
      })
      expect(visibility.isCredentialVisible({ providerId: 'slack', type: 'managed_oauth' })).toBe(
        true
      )
      expect(visibility.isCredentialVisible({ providerId: 'slack', type: 'oauth' })).toBe(false)
    }
  )

  it('still applies allowlists and kill switches to enrolled OAuth', () => {
    for (const blockVisibility of [
      null,
      {
        revealed: new Set(['slack_v2']),
        disabled: new Set(['slack_v2']),
        previewTagged: new Set<string>(),
      },
    ]) {
      const visibility = createIntegrationCredentialVisibility({
        allowedIntegrationTypes: blockVisibility ? new Set(['slack_v2']) : new Set(),
        blockVisibility,
        oauthServices: SERVICES,
      })
      expect(visibility.isCredentialVisible({ providerId: 'slack', type: 'managed_oauth' })).toBe(
        false
      )
      expect(visibility.isCredentialVisible({ providerId: 'unknown', type: 'managed_oauth' })).toBe(
        false
      )
    }
  })

  it('exposes released Slack custom-bot credentials without a preview reveal', () => {
    const visibility = createIntegrationCredentialVisibility({
      allowedIntegrationTypes: new Set(['slack_v2']),
      blockVisibility: null,
      oauthServices: SERVICES,
    })

    const credential = { providerId: 'slack-custom-bot', type: 'service_account' } as const
    expect(visibility.isCredentialVisible(credential)).toBe(true)
  })

  it('keeps custom bots available with partial OAuth configuration unless Slack is disabled', () => {
    getIntegrationAvailabilityMock.mockReturnValue([
      availability('slack_v2', 'limited', {
        oauthAvailable: false,
        serviceAccountAvailable: true,
      }),
    ])
    const visibility = createIntegrationCredentialVisibility({
      allowedIntegrationTypes: new Set(['slack_v2']),
      blockVisibility: null,
      oauthServices: SERVICES,
    })
    const disabled = createIntegrationCredentialVisibility({
      allowedIntegrationTypes: new Set(['slack_v2']),
      blockVisibility: {
        revealed: new Set(['slack_v2']),
        disabled: new Set(['slack_v2']),
        previewTagged: new Set(['slack_v2']),
      },
      oauthServices: SERVICES,
    })

    const credential = {
      providerId: 'slack-custom-bot',
      type: 'service_account',
    } as const
    expect(visibility.isCredentialVisible(credential)).toBe(true)
    expect(disabled.isCredentialVisible(credential)).toBe(false)
  })

  it('keeps GitLab personal tokens visible after the GitLab block moves to a new version', () => {
    getIntegrationAvailabilityMock.mockReturnValue([
      availability('gitlab_v2', 'ready', { oauthAvailable: false, serviceAccountAvailable: true }),
    ])
    const visibility = createIntegrationCredentialVisibility({
      allowedIntegrationTypes: new Set(['gitlab_v2']),
      blockVisibility: null,
      oauthServices: SERVICES,
    })

    expect(visibility.isCredentialVisible({ providerId: 'gitlab', type: 'personal_token' })).toBe(
      true
    )
  })

  it('leaves non-integration credentials visible', () => {
    const visibility = createIntegrationCredentialVisibility({
      allowedIntegrationTypes: new Set(),
      blockVisibility: null,
      oauthServices: SERVICES,
    })

    expect(
      visibility.isCredentialVisible({
        providerId: 'claude-platform',
        type: 'service_account',
      })
    ).toBe(true)
  })
  it('shows credentials of a service only preview blocks use once one is revealed and allowed', () => {
    const previewBlock = {
      type: 'preview_only_docs',
      preview: true,
      subBlocks: [{ id: 'credential', type: 'oauth-input', serviceId: 'preview-only' }],
    }
    getBlockRegistryMock.mockReturnValue({ preview_only_docs: previewBlock } as never)
    getBlockMock.mockImplementation((type: string) =>
      type === previewBlock.type ? (previewBlock as never) : undefined
    )
    const service: OAuthServiceMetadata = {
      serviceId: 'preview-only',
      providerId: 'preview-only',
      serviceAccountProviderId: 'preview-only-service-account',
      authType: 'oauth',
      name: 'Preview Only',
      description: 'Preview-only service',
      baseProvider: 'preview-only',
    }
    const identity = {
      providerId: 'preview-only-service-account',
      type: 'service_account',
    } as const
    const visibility = (allowed: ReadonlySet<string> | null, revealed: boolean, disabled = false) =>
      createIntegrationCredentialVisibility({
        allowedIntegrationTypes: allowed,
        oauthServices: [service],
        blockVisibility: {
          revealed: new Set(revealed ? [previewBlock.type] : []),
          previewTagged: new Set(),
          disabled: new Set(disabled ? [previewBlock.type] : []),
        },
      })

    expect(visibility(null, true).isCredentialVisible(identity)).toBe(true)
    expect(visibility(new Set([previewBlock.type]), true).isCredentialVisible(identity)).toBe(true)
    expect(visibility(null, false).isCredentialVisible(identity)).toBe(false)
    expect(visibility(null, true, true).isCredentialVisible(identity)).toBe(false)
    expect(visibility(new Set(['slack_v2']), true).isCredentialVisible(identity)).toBe(false)

    for (const type of ['oauth', 'managed_oauth'] as const) {
      const userIdentity = { providerId: 'preview-only', type }
      expect(visibility(null, true).isCredentialVisible(userIdentity)).toBe(true)
      expect(visibility(null, false).isCredentialVisible(userIdentity)).toBe(false)
      expect(visibility(null, true, true).isCredentialVisible(userIdentity)).toBe(false)
      expect(visibility(new Set(['slack_v2']), true).isCredentialVisible(userIdentity)).toBe(false)
    }
    expect(visibility(null, false).isOAuthServiceVisible(service)).toBe(false)
    expect(visibility(new Set(['slack_v2']), true).isOAuthServiceVisible(service)).toBe(false)
    expect(visibility(null, true).isOAuthServiceVisible(service)).toBe(true)
  })

  it("keeps credentials visible when a non-preview block also names a preview block's service", () => {
    const previewBlock = {
      type: 'shared_service_v2',
      preview: true,
      subBlocks: [{ id: 'credential', type: 'oauth-input', serviceId: 'shared-service' }],
    }
    const hiddenBlock = {
      type: 'shared_service',
      hideFromToolbar: true,
      subBlocks: [{ id: 'credential', type: 'oauth-input', serviceId: 'shared-service' }],
    }
    const blocks: Record<string, unknown> = {
      [previewBlock.type]: previewBlock,
      [hiddenBlock.type]: hiddenBlock,
    }
    getBlockRegistryMock.mockReturnValue(blocks as never)
    getBlockMock.mockImplementation((type: string) => blocks[type] as never)
    const service: OAuthServiceMetadata = {
      serviceId: 'shared-service',
      providerId: 'shared-service',
      serviceAccountProviderId: 'shared-service-account',
      authType: 'oauth',
      name: 'Shared Service',
      description: 'Service named by a preview and a non-preview block',
      baseProvider: 'shared-service',
    }
    const visibility = createIntegrationCredentialVisibility({
      allowedIntegrationTypes: null,
      oauthServices: [service],
      blockVisibility: { revealed: new Set(), previewTagged: new Set(), disabled: new Set() },
    })

    for (const type of ['oauth', 'managed_oauth'] as const) {
      expect(visibility.isCredentialVisible({ providerId: 'shared-service', type })).toBe(true)
    }
    expect(visibility.isOAuthServiceVisible(service)).toBe(true)
  })
})
