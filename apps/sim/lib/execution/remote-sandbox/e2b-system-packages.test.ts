import { setEnv } from '@sim/testing/mocks/env.mock'
import { describe, expect, it, vi } from 'vitest'
import { CodeLanguage } from '@/lib/execution/languages'

const { mockBuildInBackground, mockBuilder } = vi.hoisted(() => {
  const builder = {
    fromTemplate: vi.fn(),
    makeDir: vi.fn(),
    runCmd: vi.fn(),
    setEnvs: vi.fn(),
  }
  return {
    mockBuildInBackground: vi.fn(),
    mockBuilder: builder,
  }
})

vi.mock('@e2b/code-interpreter', () => {
  const Template = Object.assign(() => mockBuilder, {
    buildInBackground: mockBuildInBackground,
  })
  return { Template }
})

import {
  E2B_SANDBOX_MATERIALIZER_REVISION,
  e2bMaterializationGeneration,
  e2bProvider,
  sandboxImageName,
} from '@/lib/execution/remote-sandbox/e2b'

setEnv({
  E2B_API_KEY: 'test-key',
  E2B_DOMAIN: undefined,
  E2B_FUNCTION_TEMPLATE_ID: 'sim-function:f47ac10b-58cc-4372-a567-0e02b2c3d479',
  E2B_FUNCTION_TEMPLATE_GENERATION: '1785792000000',
})

describe('E2B system package image layer', () => {
  it('changes the child family when the immutable base or materializer revision changes', () => {
    const specHash = 'abcdef0123456789abcdef0123456789'
    const baseTemplate = 'sim-function:f47ac10b-58cc-4372-a567-0e02b2c3d479'

    const generation = e2bMaterializationGeneration(1785792000000)
    expect(sandboxImageName(specHash, baseTemplate, generation)).not.toBe(
      sandboxImageName(specHash, 'sim-function:9f12a6cf-a38e-4a34-a2ab-6f8e03ac451a', generation)
    )
    expect(sandboxImageName(specHash, baseTemplate, generation)).not.toBe(
      sandboxImageName(
        specHash,
        baseTemplate,
        e2bMaterializationGeneration(1785792000000, E2B_SANDBOX_MATERIALIZER_REVISION + 1)
      )
    )
    expect(sandboxImageName(specHash, baseTemplate, generation).length).toBeLessThanOrEqual(63)
  })

  it('rejects a queued materialization with a mutable base reference', async () => {
    const images = e2bProvider.images
    if (!images) throw new Error('E2B image materialization is unavailable')
    const materialization = images.materialization('abcdef0123456789abcdef0123456789')

    await expect(
      images.startBuild(
        {
          language: CodeLanguage.Python,
          dependencies: ['requests'],
          cliTools: [],
          systemPackages: [],
        },
        'abcdef0123456789abcdef0123456789',
        { ...materialization, baseImageRef: 'sim-function:latest' }
      )
    ).rejects.toThrow('immutable E2B build reference')
    expect(mockBuildInBackground).not.toHaveBeenCalled()
  })
})
