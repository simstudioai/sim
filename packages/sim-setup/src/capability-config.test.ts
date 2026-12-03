import {
  defineCapability,
  ENV_CAPABILITIES,
  envField,
  SANDBOX_CAPABILITY,
  validateCapabilityFieldInput,
} from '@sim/deployment-config/env-capabilities'
import { describe, expect, it } from 'vitest'
import {
  CAPABILITY_SETUPS,
  defineCapabilitySetup,
  matchesSetupCondition,
  SANDBOX_SETUP,
} from './capability-config'

describe('capability setup configuration', () => {
  it('maps every runtime capability and provider exactly once', () => {
    expect(CAPABILITY_SETUPS.map((setup) => setup.definition.id)).toEqual(
      ENV_CAPABILITIES.map((capability) => capability.id)
    )
    for (const setup of CAPABILITY_SETUPS) {
      expect(Object.keys(setup.providers).sort()).toEqual(
        setup.definition.providers.map((provider) => provider.id).sort()
      )
    }
  })

  it('fails fast when CLI prompts omit a runtime-owned provider field', () => {
    const definition = defineCapability({
      strategy: 'fallback',
      id: 'sample',
      label: 'Sample',
      providers: [
        {
          id: 'remote',
          label: 'Remote',
          activation: { mode: 'any-present', keys: ['REMOTE_KEY'] },
          requires: envField('REMOTE_KEY'),
        },
      ],
    } as const)

    expect(() =>
      defineCapabilitySetup(definition, {
        label: 'Sample',
        message: 'Sample provider?',
        actions: {},
        providers: { remote: { prompts: [] } },
        optionOrder: ['remote'],
      } as never)
    ).toThrow(/missing: REMOTE_KEY/)

    expect(() =>
      defineCapabilitySetup(definition, {
        label: 'Sample',
        message: 'Sample provider?',
        actions: {},
        providers: {
          remote: {
            env: { MISSPELLED_REMOTE_KEY: 'true' },
            prompts: [{ type: 'field', key: 'REMOTE_KEY', input: 'secret' }],
          },
        },
        optionOrder: ['remote'],
      })
    ).toThrow(/unknown: MISSPELLED_REMOTE_KEY/)
  })

  it('keeps existing Kubernetes overrides selected, so accepting the wizard never drops them', () => {
    const overrides = SANDBOX_SETUP.providers.kubernetes.prompts.find(
      (prompt) => prompt.type === 'choice' && prompt.id === 'kubernetes-overrides'
    )
    const custom =
      overrides?.type === 'choice'
        ? overrides.options.find((option) => option.id === 'custom')
        : undefined
    const currentWhen = custom?.currentWhen
    expect(currentWhen).toBeDefined()
    if (!currentWhen) return
    expect(matchesSetupCondition(currentWhen, { SANDBOX_K8S_MEMORY: '4Gi' })).toBe(true)
    expect(matchesSetupCondition(currentWhen, { SANDBOX_K8S_IMAGE_PULL_SECRET: 'ghcr' })).toBe(true)
    expect(matchesSetupCondition(currentWhen, { SANDBOX_K8S_RUNTIME_CLASS: 'gvisor' })).toBe(false)
  })

  it('rejects a sandbox namespace Kubernetes would refuse, and validates it as the wizard asks', () => {
    const accepts = (value: string) =>
      validateCapabilityFieldInput(SANDBOX_CAPABILITY, 'SANDBOX_K8S_NAMESPACE', value, 'kubernetes')
    expect(accepts('sim-sandboxes')).toBeUndefined()
    expect(accepts('a'.repeat(63))).toBeUndefined()
    for (const invalid of ['Sim-Sandboxes', 'sim_sandboxes', '-sim', 'sim-', 'sim.sandboxes']) {
      expect(accepts(invalid)).toMatch(/DNS-1123 label/)
    }
    expect(accepts('a'.repeat(64))).toMatch(/DNS-1123 label/)
    const prompt = SANDBOX_SETUP.providers.kubernetes.prompts.find(
      (candidate) => candidate.type === 'field' && candidate.key === 'SANDBOX_K8S_NAMESPACE'
    )
    expect(prompt?.type === 'field' && prompt.validate).toBe(true)
  })

  it('keeps the shared-kernel opt-in as the current isolation choice when a runtime class is also set', () => {
    const isolation = SANDBOX_SETUP.providers.kubernetes.prompts.find(
      (prompt) => prompt.type === 'choice' && prompt.id === 'kubernetes-isolation'
    )
    const options = isolation?.type === 'choice' ? isolation.options : []
    const values = { SANDBOX_K8S_RUNTIME_CLASS: 'gvisor', SANDBOX_K8S_ALLOW_UNISOLATED: 'true' }
    const current = options.filter(
      (option) => option.currentWhen && matchesSetupCondition(option.currentWhen, values)
    )
    expect(current.map((option) => option.id)).toEqual(['unisolated'])
  })
})
