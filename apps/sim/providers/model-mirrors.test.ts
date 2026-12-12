/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { type ProviderDeclaration, resolveProviderDeclarations } from '@/providers/model-mirrors'

const SOURCE: ProviderDeclaration['models'][number] = {
  id: 'source-model',
  pricing: {
    input: 1,
    cachedInput: 0.1,
    output: 4,
    tiers: [{ aboveInputTokens: 1000, input: 2, output: 8 }],
    updatedAt: '2026-01-01',
  },
  capabilities: {
    verbosity: { values: ['low'] },
    reasoningEffort: { values: ['low', 'high'], streamed: 'summary' },
    maxOutputTokens: 100,
  },
  contextWindow: 1000,
  releaseDate: '2026-01-01',
  recommended: true,
  sunset: { status: 'deprecated' },
}

type Mirror = Extract<ProviderDeclaration['models'][number], { mirrorOf: string }>

/** Declares the reseller first, so every case also covers a mirror that precedes its source. */
function resolveMirror(mirror: Omit<Mirror, 'id' | 'mirrorOf'>, mirrorOf = 'source-model') {
  const base = { name: '', description: '', defaultModel: '' }
  const resolved = resolveProviderDeclarations({
    reseller: {
      ...base,
      id: 'reseller',
      models: [{ ...mirror, mirrorOf, id: 'reseller/source-model' }],
    },
    vendor: { ...base, id: 'vendor', models: [SOURCE] },
  })
  return resolved.reseller.models[0]
}

describe('resolveProviderDeclarations', () => {
  it('takes rates from the source but not its retirement or promotion', () => {
    expect(resolveMirror({ pricing: { updatedAt: '2026-02-02' } })).toEqual({
      id: 'reseller/source-model',
      pricing: { ...SOURCE.pricing, updatedAt: '2026-02-02' },
      capabilities: SOURCE.capabilities,
      contextWindow: 1000,
      releaseDate: '2026-01-01',
    })
  })

  it("keeps the mirror's own listing fields over the source's", () => {
    const listing = {
      contextWindow: 500,
      releaseDate: '2026-03-03',
      sunset: { status: 'legacy' as const },
    }
    expect(resolveMirror({ pricing: { updatedAt: '2026-02-02' }, ...listing })).toMatchObject(
      listing
    )
  })

  it('replaces rates whole, leaving no source tier or cached rate to bill at', () => {
    const pricing = { input: 3, output: 9, updatedAt: '2026-02-02' }
    expect(resolveMirror({ pricing }).pricing).toEqual(pricing)
  })

  it('replaces one capability whole, drops an undefined one, and keeps the rest', () => {
    const { capabilities } = resolveMirror({
      pricing: { updatedAt: '2026-02-02' },
      capabilities: { reasoningEffort: { values: ['low'] }, verbosity: undefined },
    })
    expect(capabilities).toStrictEqual({
      reasoningEffort: { values: ['low'] },
      maxOutputTokens: 100,
    })
  })

  it('rejects a mirror of a model no provider declares', () => {
    expect(() => resolveMirror({ pricing: { updatedAt: '2026-02-02' } }, 'missing')).toThrow(
      'missing'
    )
  })
})
