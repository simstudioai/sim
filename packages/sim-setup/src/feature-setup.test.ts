import {
  SANDBOX_CAPABILITY,
  validateCapabilityFieldInput,
} from '@sim/deployment-config/env-capabilities'
import { describe, expect, it, vi } from 'vitest'

const { mockSelect } = vi.hoisted(() => ({ mockSelect: vi.fn() }))

vi.mock('./prompter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./prompter')>()
  return { ...actual, select: mockSelect }
})

import { SANDBOX_SETUP, type SetupDeployment } from './capability-config'
import { promptCapabilitySetup } from './capability-setup'
import type { ConfigurationSource } from './configuration-sources'
import { resolveFeatureSetupDestination } from './feature-setup'

const E2B_FUNCTION_TEMPLATE_ID = 'sim-function:00000000-0000-4000-8000-000000000001'
const DAYTONA_FUNCTION_SNAPSHOT_ID = '00000000-0000-4000-8000-000000000002'

function source(
  kind: ConfigurationSource['kind'],
  managedByCurrentCheckout: boolean,
  values: Map<string, string> | null = new Map()
): ConfigurationSource {
  return {
    kind,
    label: `${kind} source`,
    location: `${kind} location`,
    values,
    managedByCurrentCheckout,
  }
}

describe('resolveFeatureSetupDestination', () => {
  it('refuses effective sources this checkout cannot safely update', () => {
    expect(() => resolveFeatureSetupDestination([source('dev', false)])).toThrow(
      /No effective configuration is safely writable/
    )
    expect(() => resolveFeatureSetupDestination([source('helm', false)])).toThrow(
      /No effective configuration is safely writable/
    )
  })

  it('refuses an unreadable managed source instead of claiming success', () => {
    expect(() => resolveFeatureSetupDestination([source('compose', true, null)])).toThrow(
      /effective environment could not be resolved/
    )
  })
})

describe('sandbox capability setup', () => {
  it('requires immutable Function base references', () => {
    expect(
      validateCapabilityFieldInput(
        SANDBOX_CAPABILITY,
        'DAYTONA_FUNCTION_SNAPSHOT_ID',
        DAYTONA_FUNCTION_SNAPSHOT_ID
      )
    ).toBeUndefined()
    expect(
      validateCapabilityFieldInput(
        SANDBOX_CAPABILITY,
        'DAYTONA_FUNCTION_SNAPSHOT_ID',
        'mothership-shell:v1'
      )
    ).toContain('immutable Daytona snapshot ID')
    expect(
      validateCapabilityFieldInput(
        SANDBOX_CAPABILITY,
        'E2B_FUNCTION_TEMPLATE_ID',
        E2B_FUNCTION_TEMPLATE_ID
      )
    ).toBeUndefined()
    expect(
      validateCapabilityFieldInput(
        SANDBOX_CAPABILITY,
        'E2B_FUNCTION_TEMPLATE_ID',
        'sim-function:latest'
      )
    ).toContain('immutable E2B build reference')
  })
})

describe('sandbox providers offered per deployment', () => {
  async function offeredSandboxProviders(
    deployment: SetupDeployment,
    current: Record<string, string> = {}
  ): Promise<string[]> {
    mockSelect.mockReset()
    mockSelect.mockResolvedValue('disabled')
    await promptCapabilitySetup(SANDBOX_SETUP, new Map(Object.entries(current)), { deployment })
    const [{ options }] = mockSelect.mock.calls[0] as [{ options: { value: string }[] }]
    return options.map((option) => option.value)
  }

  it('does not offer Kubernetes sandboxes to a Compose install', async () => {
    expect(await offeredSandboxProviders('compose')).not.toContain('kubernetes')
  })

  it('keeps Kubernetes sandboxes for source checkouts', async () => {
    expect(await offeredSandboxProviders('development')).toContain('kubernetes')
  })

  it('still lists Kubernetes on Compose while it is the configured provider', async () => {
    const offered = await offeredSandboxProviders('compose', {
      SANDBOX_PROVIDER: 'kubernetes',
      SANDBOX_K8S_RUNTIME_CLASS: 'gvisor',
    })
    expect(offered).toContain('kubernetes')
  })
})
