import { describe, expect, it } from 'vitest'
import { createAccessRequestCatalog } from '@/lib/access-requests/targets'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { withPermissionGroupAccessState } from '@/ee/access-control/utils/access-state'

const catalog = createAccessRequestCatalog({
  integrations: [],
  providers: ['openai', 'anthropic', 'cohere', 'falai'].map((id) => ({ id, label: id })),
  models: [],
  tools: [],
  knowledgeConnectors: [],
})
const set = (
  config: typeof DEFAULT_PERMISSION_GROUP_CONFIG,
  id: string,
  state: 'allowed' | 'requestable' | 'unavailable'
) => withPermissionGroupAccessState(config, { kind: 'provider', id }, state, catalog)

it('stops withholding an integration that was withheld under its retired id', () => {
  const slack = createAccessRequestCatalog({
    integrations: [{ id: 'slack_v2', label: 'Slack' }],
    providers: [],
    models: [],
    tools: [],
    knowledgeConnectors: [],
  })
  const config = {
    ...DEFAULT_PERMISSION_GROUP_CONFIG,
    allowedIntegrations: [],
    deniedAccessRequests: ['integration:slack', 'integration:github'],
  }
  const next = withPermissionGroupAccessState(
    config,
    { kind: 'integration', id: 'slack_v2' },
    'requestable',
    slack
  )
  expect(next.deniedAccessRequests).toEqual(['integration:github'])
})

describe('model vendors in the group editor', () => {
  it('blocks a vendor without restricting chat providers, and undoes it', () => {
    const blocked = set(DEFAULT_PERMISSION_GROUP_CONFIG, 'falai', 'unavailable')
    expect(blocked).toMatchObject({
      allowedModelProviders: null,
      deniedModelVendors: ['falai'],
      deniedAccessRequests: ['provider:falai'],
    })
    expect(set(blocked, 'falai', 'allowed')).toEqual(DEFAULT_PERMISSION_GROUP_CONFIG)
  })

  it('never writes a vendor into the chat provider allowlist', () => {
    const restricted = set(DEFAULT_PERMISSION_GROUP_CONFIG, 'openai', 'requestable')
    expect(restricted.allowedModelProviders).toEqual(['anthropic'])
    expect(restricted.deniedModelVendors).toEqual([])
    expect(set(restricted, 'openai', 'allowed').allowedModelProviders).toBeNull()
  })
})
