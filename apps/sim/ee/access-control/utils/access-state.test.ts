import { describe, expect, it } from 'vitest'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { withPermissionGroupAccessState } from '@/ee/access-control/utils/access-state'
import { createAccessRequestCatalog } from '@/ee/access-requests/lib/targets'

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
