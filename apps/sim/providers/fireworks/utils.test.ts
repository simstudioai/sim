import { describe, expect, it } from 'vitest'
import { resolveFireworksWireModel } from '@/providers/fireworks/utils'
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
