import { describe, expect, it } from 'vitest'
import { resolveFireworksWireModel, toFireworksCatalogModelId } from '@/providers/fireworks/utils'
import { getStaticProviderModels } from '@/providers/models'

describe('resolveFireworksWireModel', () => {
  it('maps the static hosted catalog ids to their serverless resource paths', () => {
    expect(resolveFireworksWireModel('glm-5.2')).toBe('accounts/fireworks/models/glm-5p2')
    expect(resolveFireworksWireModel('kimi-k3')).toBe('accounts/fireworks/models/kimi-k3')
    expect(resolveFireworksWireModel('kimi-k3.1-pro')).toBe(
      'accounts/fireworks/models/kimi-k3p1-pro'
    )
  })

  it('resolves every static catalog id to a serverless resource path', () => {
    for (const { id } of getStaticProviderModels('fireworks')) {
      expect(resolveFireworksWireModel(id.replace(/^fireworks\//, ''))).toMatch(
        /^accounts\/fireworks\/models\//
      )
    }
  })

  it('passes user-configured dynamic ids through untouched', () => {
    expect(resolveFireworksWireModel('accounts/acme/models/custom')).toBe(
      'accounts/acme/models/custom'
    )
  })
})

describe('toFireworksCatalogModelId', () => {
  it('lists a discovered serverless model under the catalog id that already covers it', () => {
    for (const { id } of getStaticProviderModels('fireworks')) {
      expect(
        toFireworksCatalogModelId(resolveFireworksWireModel(id.replace(/^fireworks\//, '')))
      ).toBe(id)
    }
  })

  it('prefixes a model the catalog does not cover with its wire name', () => {
    expect(toFireworksCatalogModelId('accounts/acme/models/custom')).toBe(
      'fireworks/accounts/acme/models/custom'
    )
  })
})
