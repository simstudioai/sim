/**
 * @vitest-environment node
 */
import type { V1Container, V1Pod } from '@kubernetes/client-node'
import {
  SANDBOX_AGENT_EXPIRES_AT_ENV,
  SANDBOX_AGENT_TOKEN_SHA256_ENV,
} from '@sim/sandbox-agent-protocol'
import { describe, expect, it } from 'vitest'
import { KubernetesSandboxConfigError } from '@/lib/execution/remote-sandbox/kubernetes/errors'
import { buildSandboxPod } from '@/lib/execution/remote-sandbox/kubernetes/pod'
import {
  imageFor,
  type KubernetesSandboxSettings,
  readKubernetesSandboxSettings,
} from '@/lib/execution/remote-sandbox/kubernetes/settings'
import {
  deriveSandboxAgentToken,
  sandboxAgentTokenDigest,
} from '@/lib/execution/remote-sandbox/kubernetes/token'

const SECRET = 'internal-secret-internal-secret-0123456789'

function settings(overrides: Partial<KubernetesSandboxSettings> = {}): KubernetesSandboxSettings {
  return {
    namespace: 'sim-sandboxes',
    runtimeClassName: 'gvisor',
    allowUnisolated: false,
    images: { agent: 'registry/agent:1', function: 'registry/function:1', pi: 'registry/pi:1' },
    resources: { cpu: '1', memory: '2Gi', ephemeralStorage: '4Gi' },
    tokenSecret: SECRET,
    ...overrides,
  }
}

function build(overrides: Partial<Parameters<typeof buildSandboxPod>[0]> = {}): V1Pod {
  const name = 'sim-sbx-test'
  return buildSandboxPod({
    name,
    kind: 'code',
    image: 'registry/function:1',
    settings: settings(),
    tokenDigest: sandboxAgentTokenDigest(deriveSandboxAgentToken(SECRET, name)),
    expiresAtMs: 1_800_000_000_000,
    ...overrides,
  })
}

function sandboxContainer(pod: V1Pod): V1Container {
  const container = pod.spec?.containers.find(({ name }) => name === 'sandbox')
  if (!container) throw new Error('no sandbox container')
  return container
}

function allContainers(pod: V1Pod): V1Container[] {
  return [...(pod.spec?.initContainers ?? []), ...(pod.spec?.containers ?? [])]
}

describe('sandbox pod isolation', () => {
  it('runs under the configured RuntimeClass', () => {
    expect(build().spec?.runtimeClassName).toBe('gvisor')
  })

  it('names no RuntimeClass only when the operator opted into a shared kernel without one', () => {
    const pod = build({
      settings: settings({ runtimeClassName: undefined, allowUnisolated: true }),
    })
    expect(pod.spec).not.toHaveProperty('runtimeClassName')
  })

  it('gives sandbox code no service-account token and no Service environment', () => {
    const spec = build().spec
    expect(spec?.automountServiceAccountToken).toBe(false)
    expect(spec?.enableServiceLinks).toBe(false)
  })

  it('shares no host namespace', () => {
    const spec = build().spec
    expect(spec?.hostNetwork).toBe(false)
    expect(spec?.hostPID).toBe(false)
    expect(spec?.hostIPC).toBe(false)
  })

  it('drops every capability and adds back only what the agent needs, in every container', () => {
    const [installer, sandbox] = allContainers(build())
    expect(installer.securityContext?.capabilities).toEqual({ drop: ['ALL'] })
    expect(sandbox.securityContext?.capabilities?.drop).toEqual(['ALL'])
    expect([...(sandbox.securityContext?.capabilities?.add ?? [])].sort()).toEqual([
      'CHOWN',
      'DAC_OVERRIDE',
      'FOWNER',
      'KILL',
      'SETGID',
      'SETUID',
    ])
  })

  it('forbids privilege escalation and privileged mode, with the runtime default seccomp filter', () => {
    for (const container of allContainers(build())) {
      expect(container.securityContext?.allowPrivilegeEscalation).toBe(false)
      expect(container.securityContext?.privileged).toBe(false)
      expect(container.securityContext?.seccompProfile).toEqual({ type: 'RuntimeDefault' })
    }
  })

  it('mounts the agent binary read-only in the sandbox, so user code cannot replace it', () => {
    const pod = build()
    const agentMount = sandboxContainer(pod).volumeMounts?.find(
      ({ mountPath }) => mountPath === '/opt/sim-agent'
    )
    expect(agentMount?.readOnly).toBe(true)
    expect(sandboxContainer(pod).command).toEqual(['/opt/sim-agent/sim-sandbox-agent'])
    const installer = pod.spec?.initContainers?.[0]
    expect(installer?.image).toBe('registry/agent:1')
    expect(installer?.command).toEqual([
      '/sim-sandbox-agent',
      'install',
      '/opt/sim-agent/sim-sandbox-agent',
    ])
  })

  it('shares the process namespace, so zombies the agent leaves are reaped', () => {
    expect(build().spec?.shareProcessNamespace).toBe(true)
  })

  it('never restarts and is ended by Kubernetes at the 24-hour cap', () => {
    const spec = build().spec
    expect(spec?.restartPolicy).toBe('Never')
    expect(spec?.activeDeadlineSeconds).toBe(24 * 60 * 60)
  })

  it('hands the agent only the token digest, never the token', () => {
    const name = 'sim-sbx-test'
    const token = deriveSandboxAgentToken(SECRET, name)
    const pod = build({ name })
    const env = sandboxContainer(pod).env ?? []
    expect(env.find((entry) => entry.name === SANDBOX_AGENT_TOKEN_SHA256_ENV)?.value).toBe(
      sandboxAgentTokenDigest(token)
    )
    expect(env.find((entry) => entry.name === SANDBOX_AGENT_EXPIRES_AT_ENV)?.value).toBe(
      '1800000000000'
    )
    expect(JSON.stringify(pod)).not.toContain(token)
  })
})

describe('sandbox pod resources', () => {
  it('limits the sandbox and requests half of each limit', () => {
    expect(sandboxContainer(build()).resources).toEqual({
      limits: { cpu: '1', memory: '2Gi', 'ephemeral-storage': '4Gi' },
      requests: { cpu: '500m', memory: '1073741824', 'ephemeral-storage': '2147483648' },
    })
  })

  it('gives the agent installer explicit requests and limits, so quota never sizes it by default', () => {
    const installer = build().spec?.initContainers?.[0]
    for (const bound of [installer?.resources?.requests, installer?.resources?.limits]) {
      expect(Object.keys(bound ?? {}).sort()).toEqual(['cpu', 'ephemeral-storage', 'memory'])
    }
  })

  it('caps every writable scratch volume at the ephemeral-storage limit', () => {
    const volumes = build().spec?.volumes ?? []
    const mounts = sandboxContainer(build()).volumeMounts ?? []
    for (const path of ['/tmp', '/home/user', '/opt/sim-deps']) {
      const mount = mounts.find(({ mountPath }) => mountPath === path)
      expect(mount?.readOnly).toBeFalsy()
      expect(volumes.find(({ name }) => name === mount?.name)?.emptyDir?.sizeLimit).toBe('4Gi')
    }
  })
})

describe('sandbox pod labels', () => {
  it('marks the pod Sim-managed with its kind and deadline, and labels a session by digest', () => {
    const metadata = build({ kind: 'pi', sessionLabel: 'a'.repeat(40) }).metadata
    expect(metadata?.labels).toEqual({
      'app.kubernetes.io/managed-by': 'sim',
      'sim.ai/sandbox-kind': 'pi',
      'sim.ai/session': 'a'.repeat(40),
    })
    expect(metadata?.annotations).toEqual({ 'sim.ai/expires-at': '1800000000000' })
  })

  it('leaves a one-shot pod without a session label', () => {
    expect(build().metadata?.labels).not.toHaveProperty('sim.ai/session')
  })
})

describe('Kubernetes sandbox settings', () => {
  it('refuses to run without an isolating RuntimeClass unless the operator opts in', () => {
    expect(() => readKubernetesSandboxSettings({ INTERNAL_API_SECRET: SECRET })).toThrow(
      KubernetesSandboxConfigError
    )
    expect(() =>
      readKubernetesSandboxSettings({
        INTERNAL_API_SECRET: SECRET,
        SANDBOX_K8S_ALLOW_UNISOLATED: 'false',
      })
    ).toThrow(/SANDBOX_K8S_RUNTIME_CLASS/)
    expect(
      readKubernetesSandboxSettings({
        INTERNAL_API_SECRET: SECRET,
        SANDBOX_K8S_ALLOW_UNISOLATED: 'true',
      }).allowUnisolated
    ).toBe(true)
  })

  it('fails a Mothership or doc sandbox closed when its image is unset', () => {
    const resolved = settings()
    expect(() => imageFor('mothership', resolved)).toThrow(/SANDBOX_K8S_MOTHERSHIP_IMAGE/)
    expect(() => imageFor('doc', resolved)).toThrow(/SANDBOX_K8S_DOC_IMAGE/)
  })

  it('never lets a caller image displace the Pi, Mothership, or doc image', () => {
    const resolved = settings({ images: { ...settings().images, mothership: 'registry/shell:1' } })
    expect(imageFor('pi', resolved, 'user/image:1')).toBe('registry/pi:1')
    expect(imageFor('mothership', resolved, 'user/image:1')).toBe('registry/shell:1')
    expect(imageFor('code', resolved, 'user/image:1')).toBe('user/image:1')
  })

  it('rejects a malformed resource quantity or node selector by name', () => {
    expect(() =>
      readKubernetesSandboxSettings({
        INTERNAL_API_SECRET: SECRET,
        SANDBOX_K8S_RUNTIME_CLASS: 'gvisor',
        SANDBOX_K8S_MEMORY: 'lots',
      })
    ).toThrow(/SANDBOX_K8S_MEMORY/)
    expect(() =>
      readKubernetesSandboxSettings({
        INTERNAL_API_SECRET: SECRET,
        SANDBOX_K8S_RUNTIME_CLASS: 'gvisor',
        SANDBOX_K8S_NODE_SELECTOR: '["not", "an", "object"]',
      })
    ).toThrow(/SANDBOX_K8S_NODE_SELECTOR/)
  })
})
