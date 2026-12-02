/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { getBaseModelProviders, PROVIDER_DEFINITIONS } from '@/providers/models'
import {
  clusterOpenModelHosts,
  getOpenModelPresentation,
  OPEN_MODELS,
  type OpenModelId,
} from '@/providers/open-models'

const membersByOpenModel = new Map<OpenModelId, { providerId: string; modelId: string }[]>()
for (const [providerId, provider] of Object.entries(PROVIDER_DEFINITIONS)) {
  for (const model of provider.models) {
    if (!model.openModel) continue
    const members = membersByOpenModel.get(model.openModel) ?? []
    members.push({ providerId, modelId: model.id })
    membersByOpenModel.set(model.openModel, members)
  }
}

describe('open model registry', () => {
  it('serves every open model from at least two providers, so a group always has hosts to tell apart', () => {
    const ungrouped = Object.keys(OPEN_MODELS).filter((id) => {
      const members = membersByOpenModel.get(id as OpenModelId) ?? []
      return new Set(members.map((member) => member.providerId)).size < 2
    })
    expect(ungrouped).toEqual([])
  })

  it('gives each open model at most one member per provider, so hosts read apart', () => {
    const clashes = [...membersByOpenModel].flatMap(([openModelId, members]) => {
      const providers = members.map((member) => member.providerId)
      return providers.length === new Set(providers).size ? [] : [openModelId]
    })
    expect(clashes).toEqual([])
  })

  it('names a lab provider only when the catalog defines it', () => {
    const unknown = Object.entries(OPEN_MODELS).flatMap(([id, openModel]) =>
      'labProviderId' in openModel && !PROVIDER_DEFINITIONS[openModel.labProviderId] ? [id] : []
    )
    expect(unknown).toEqual([])
  })

  it('gives every open model a distinct name', () => {
    const names = Object.values(OPEN_MODELS).map((openModel) => openModel.name)
    expect(names.length).toBe(new Set(names).size)
  })

  it('presents a member under the lowercased id the base model list delivers', () => {
    const listedIds = new Set(Object.keys(getBaseModelProviders()))
    const unpresented = [...membersByOpenModel.values()]
      .flat()
      .map((member) => member.modelId.toLowerCase())
      .filter((id) => listedIds.has(id) && !getOpenModelPresentation(id))
    expect(unpresented).toEqual([])
  })

  it("finds every member by its provider's name, the lab's own provider included", () => {
    const unfindable = [...membersByOpenModel.values()].flat().filter(({ providerId, modelId }) => {
      const providerName = PROVIDER_DEFINITIONS[providerId].name
      return !getOpenModelPresentation(modelId)?.searchTerms.includes(providerName)
    })
    expect(unfindable).toEqual([])
  })
})

describe('clusterOpenModelHosts', () => {
  it("gathers an open model's hosts at its first host, lab first, leaving every other option in place", () => {
    const options = [
      { id: 'nebius/moonshotai/kimi-k3' },
      { id: 'gpt-4o' },
      { id: 'kimi-k3' },
      { id: 'claude-sonnet-5-5' },
      { id: 'fireworks/kimi-k3' },
    ]

    expect(clusterOpenModelHosts(options).map((option) => option.id)).toEqual([
      'kimi-k3',
      'nebius/moonshotai/kimi-k3',
      'fireworks/kimi-k3',
      'gpt-4o',
      'claude-sonnet-5-5',
    ])
  })
})
