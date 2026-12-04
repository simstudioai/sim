/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import {
  KubernetesSandboxConfigError,
  toPodCreateError,
} from '@/lib/execution/remote-sandbox/kubernetes/errors'

const POLICY = 'sim-sim-sandbox-pods'

describe('toPodCreateError for an admission policy denial', () => {
  it.each([
    [
      422,
      `pods "sim-sbx-abc" is invalid: : ValidatingAdmissionPolicy '${POLICY}' with binding '${POLICY}' denied request: Every sandbox container must drop ALL capabilities.`,
    ],
    [
      403,
      `pods "sim-sbx-abc" is forbidden: ValidatingAdmissionPolicy '${POLICY}' with binding '${POLICY}' denied request: Sandbox pods must not set sysctls.`,
    ],
  ])('names the policy and the chart/app version skew on a %i', (status, message) => {
    const error = toPodCreateError({ status, message }, 'sim-sandboxes')

    expect(error).toBeInstanceOf(KubernetesSandboxConfigError)
    expect(error.message).toContain(`ValidatingAdmissionPolicy "${POLICY}"`)
    expect(error.message).toContain('upgrade the Helm chart and the app image together')
    expect(error.message).not.toContain('SANDBOX_K8S_NODE_SELECTOR')
    expect(error.message).not.toContain('sandbox Role')
  })
})
