import { REGISTRATION_MODES } from '@sim/deployment-config/registration'
import { envFlagsMockFns, resetEnvFlagsMock, resetEnvMock, setEnv, setEnvFlags } from '@sim/testing'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getDeploymentShape,
  resolveDeploymentShape,
  seedDeploymentShape,
} from '@/lib/core/config/deployment-shape'
import { resolveServerDeploymentShape } from '@/lib/core/config/deployment-shape.server'
import { DEFAULT_BLOCK_MODEL, PI_DEFAULT_MODEL } from '@/providers/default-model'
import { isKnownModelId, PROVIDER_DEFINITIONS } from '@/providers/models'

afterEach(() => {
  resetEnvFlagsMock()
  resetEnvMock()
})

/** Enum-valued fields the shape may carry, each with every value it may take. */
const ENUM_FIELDS: Record<string, readonly string[]> = {
  registrationMode: REGISTRATION_MODES,
}

/**
 * Maps whose keys and values may only be catalog model ids, which every visitor may see in the
 * pickers anyway.
 */
const MODEL_ID_MAP_FIELDS = new Set(['modelDefaults'])

/** Whether `value` is a catalog model id, never a URL, credential or other free text. */
function isPublicModelId(value: unknown): boolean {
  return typeof value === 'string' && isKnownModelId(value) && !/[@\s]|:\/\//.test(value)
}

/** The only nested objects the shape may carry; every value inside one must be a boolean. */
const BOOLEAN_MAP_FIELDS = new Set(['features'])

/**
 * Every value in the shape that is neither a boolean, a known enum value, nor a
 * boolean inside an allowed map, as `path: value`. The shape is serialized onto
 * `<html>` for every visitor, so anything else (a URL, a key, an id) is a leak.
 */
function nonPublicValues(shape: Record<string, unknown>): string[] {
  const findings: string[] = []
  for (const [key, value] of Object.entries(shape)) {
    if (typeof value === 'boolean') continue
    if (key in ENUM_FIELDS) {
      if (!ENUM_FIELDS[key].includes(value as string)) findings.push(`${key}: ${String(value)}`)
      continue
    }
    if (MODEL_ID_MAP_FIELDS.has(key) && value && typeof value === 'object') {
      for (const [declared, resolved] of Object.entries(value)) {
        if (!isPublicModelId(declared) || !isPublicModelId(resolved)) {
          findings.push(`${key}.${declared}: ${JSON.stringify(resolved)}`)
        }
      }
      continue
    }
    if (
      BOOLEAN_MAP_FIELDS.has(key) &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value)
    ) {
      for (const [nestedKey, nestedValue] of Object.entries(value)) {
        if (typeof nestedValue !== 'boolean') {
          findings.push(`${key}.${nestedKey}: ${JSON.stringify(nestedValue)}`)
        }
      }
      continue
    }
    findings.push(`${key}: ${JSON.stringify(value)}`)
  }
  return findings
}

describe('resolveDeploymentShape as a public surface', () => {
  it.each([
    ['self-hosted defaults', {}],
    [
      'a hosted deployment with billing and a restricted mode',
      { isHosted: true, isBillingEnabled: true, registrationMode: 'closed-no-email' as const },
    ],
  ])('carries only booleans and known enum values for %s', (_label, flags) => {
    setEnvFlags(flags)

    expect(nonPublicValues({ ...resolveDeploymentShape() })).toEqual([])
  })

  it.each([
    'https://user:token@models.internal.example.com/v1',
    'litellm/https://user:token@models.internal.example.com',
    'bedrock/anthropic.claude-sonnet-5-5',
  ])('keeps the server shape public whatever DEFAULT_MODEL holds: %s', (configured) => {
    setEnv({ DEFAULT_MODEL: configured })

    expect(nonPublicValues({ ...resolveServerDeploymentShape() })).toEqual([])
  })
})

describe('getDeploymentShape on the server', () => {
  it('answers from the env flags and ignores seeding, which is browser-only', () => {
    seedDeploymentShape({ ...resolveDeploymentShape(), hosted: true })

    expect(getDeploymentShape().hosted).toBe(false)
  })
})

describe('provider credentials the deployment supplies', () => {
  it('carries the server answers for Bedrock, Azure and Cohere, on every surface that seeds a shape', () => {
    setEnvFlags({
      isBedrockDeploymentCredentialsEnabled: true,
      isAzureConfigured: true,
      isCohereConfigured: true,
    })

    for (const shape of [resolveDeploymentShape(), resolveServerDeploymentShape()]) {
      expect(shape).toMatchObject({
        bedrockDeploymentCredentials: true,
        azureConfigured: true,
        cohereConfigured: true,
      })
    }
  })

  it('reports Bedrock deployment credentials off by default', () => {
    expect(resolveDeploymentShape().bedrockDeploymentCredentials).toBe(false)
  })
})

describe('model defaults the server projects for the browser', () => {
  it('maps each built-in declared default to the model it runs here', () => {
    expect(resolveServerDeploymentShape().modelDefaults).toEqual({
      [DEFAULT_BLOCK_MODEL]: DEFAULT_BLOCK_MODEL,
      [PI_DEFAULT_MODEL]: PI_DEFAULT_MODEL,
    })

    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['openai'])
    expect(resolveServerDeploymentShape().modelDefaults).toEqual({
      [DEFAULT_BLOCK_MODEL]: PROVIDER_DEFINITIONS.openai.defaultModel,
      [PI_DEFAULT_MODEL]: PROVIDER_DEFINITIONS.openai.defaultModel,
    })
  })

  it('leaves Pi out when the deployment allows no model it can run', () => {
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
    expect(resolveServerDeploymentShape().modelDefaults).toEqual({
      [DEFAULT_BLOCK_MODEL]: PROVIDER_DEFINITIONS.bedrock.defaultModel,
    })
  })
})
