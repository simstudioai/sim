/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { maskParamSecrets, SecretScanDepthError } from '@/tools/param-secrets'

describe('maskParamSecrets', () => {
  it('refuses, rather than overflowing, a JSON string nested too deeply under a credential key', () => {
    const nested = `${'['.repeat(20_000)}${']'.repeat(20_000)}`

    expect(() =>
      maskParamSecrets({ body: `{"token":${nested}}` }, { sources: [], passwordFields: new Set() })
    ).toThrow(SecretScanDepthError)
  })
})
