/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { PROVIDER_DEFINITIONS } from '@/providers/models'
import { OPEN_MODELS, type OpenModelId } from '@/providers/open-models'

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
  it('has a catalog member for every open model', () => {
    const orphans = Object.keys(OPEN_MODELS).filter(
      (id) => !membersByOpenModel.has(id as OpenModelId)
    )
    expect(orphans).toEqual([])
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
})
