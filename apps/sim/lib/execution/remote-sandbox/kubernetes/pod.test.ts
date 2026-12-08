/**
 * @vitest-environment node
 */
import type { V1Container, V1Pod } from '@kubernetes/client-node'
import {
  SANDBOX_AGENT_EXPIRES_AT_ENV,
  SANDBOX_AGENT_TOKEN_SHA256_ENV,
  SANDBOX_AGENT_USER_DIRS_ENV,
} from '@sim/sandbox-agent-protocol'
import { describe, expect, it } from 'vitest'
import { KubernetesSandboxConfigError } from '@/lib/execution/remote-sandbox/kubernetes/errors'
import { buildSandboxPod } from '@/lib/execution/remote-sandbox/kubernetes/pod'
import {
  halfQuantity,
  imageFor,
  type KubernetesSandboxSettings,
  readKubernetesSandboxSettings,
} from '@/lib/execution/remote-sandbox/kubernetes/settings'
import { podAgentCredentials } from '@/lib/execution/remote-sandbox/kubernetes/token'

const SECRET = 'internal-secret-internal-secret-0123456789'

function settings(overrides: Partial<KubernetesSandboxSettings> = {}): KubernetesSandboxSettings {
  return {
    namespace: 'sim-sandboxes',
    runtimeClassName: 'gvisor',
    allowUnisolated: false,
    networkGate: 'enforce',
    trustedRuntimeHandlers: [],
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
    tokenDigest: podAgentCredentials(SECRET, name).digest,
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

  it('asks Karpenter not to consolidate its node away while it runs', () => {
    expect(build().metadata?.annotations?.['karpenter.sh/do-not-disrupt']).toBe('true')
  })

  it('never restarts and is ended by Kubernetes at the 24-hour cap', () => {
    const spec = build().spec
    expect(spec?.restartPolicy).toBe('Never')
    expect(spec?.activeDeadlineSeconds).toBe(24 * 60 * 60)
  })

  it('hands the agent only the token digest, never the token', () => {
    const name = 'sim-sbx-test'
    const { token, digest } = podAgentCredentials(SECRET, name)
    const pod = build({ name })
    const env = sandboxContainer(pod).env ?? []
    expect(env.find((entry) => entry.name === SANDBOX_AGENT_TOKEN_SHA256_ENV)?.value).toBe(digest)
    expect(env.find((entry) => entry.name === SANDBOX_AGENT_EXPIRES_AT_ENV)?.value).toBe(
      '1800000000000'
    )
    expect(JSON.stringify(pod)).not.toContain(token)
  })

  it('has the agent hand the mount input and output directories to the sandbox user', () => {
    const env = sandboxContainer(build()).env ?? []
    expect(env.find((entry) => entry.name === SANDBOX_AGENT_USER_DIRS_ENV)?.value).toBe(
      '/tmp/sim/inputs,/tmp/sim/outputs'
    )
  })
})

describe('sandbox pod resources', () => {
  it('requests half of each limit as a valid whole quantity', () => {
    expect(sandboxContainer(build()).resources).toEqual({
      limits: { cpu: '1', memory: '2Gi', 'ephemeral-storage': '4Gi' },
      requests: { cpu: '500m', memory: '1073741824', 'ephemeral-storage': '2147483648' },
    })
    expect(halfQuantity('250m', 'cpu')).toBe('125m')
    expect(halfQuantity('4.014', 'cpu')).toBe('2007m')
    expect(halfQuantity('1.5Gi', 'bytes')).toBe('805306368')
    expect(halfQuantity('0.1Mi', 'bytes')).toBe('52429')
  })

  it('accepts every form of the Kubernetes quantity grammar', () => {
    expect(halfQuantity('.5Gi', 'bytes')).toBe('268435456')
    expect(halfQuantity('2.', 'cpu')).toBe('1000m')
    expect(halfQuantity('1e3', 'bytes')).toBe('500')
    expect(halfQuantity('1E', 'bytes')).toBe('500000000000000000')
    expect(halfQuantity('500000000n', 'cpu')).toBe('250m')
    expect(halfQuantity('3000u', 'cpu')).toBe('2m')
  })

  it('never requests zero, for a limit finer than the request unit', () => {
    expect(halfQuantity('100u', 'cpu')).toBe('1m')
    expect(halfQuantity('1m', 'bytes')).toBe('1')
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
    for (const path of ['/tmp', '/opt/sim-deps']) {
      const mount = mounts.find(({ mountPath }) => mountPath === path)
      expect(mount?.readOnly).toBeFalsy()
      expect(volumes.find(({ name }) => name === mount?.name)?.emptyDir?.sizeLimit).toBe('4Gi')
    }
  })

  it("leaves the user's home on the image's filesystem, so it keeps uid 1000's ownership", () => {
    const mounts = sandboxContainer(build()).volumeMounts ?? []
    expect(mounts.some(({ mountPath }) => mountPath.startsWith('/home'))).toBe(false)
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
        SANDBOX_K8S_ALLOW_UNISOLATED: false,
      })
    ).toThrow(/SANDBOX_K8S_RUNTIME_CLASS/)
    expect(
      readKubernetesSandboxSettings({
        INTERNAL_API_SECRET: SECRET,
        SANDBOX_K8S_ALLOW_UNISOLATED: true,
      }).allowUnisolated
    ).toBe(true)
  })

  it('refuses a RuntimeClass name the API server would reject, even when unisolated', () => {
    expect(() =>
      readKubernetesSandboxSettings({
        INTERNAL_API_SECRET: SECRET,
        SANDBOX_K8S_RUNTIME_CLASS: 'g visor',
        SANDBOX_K8S_ALLOW_UNISOLATED: true,
      })
    ).toThrow(/SANDBOX_K8S_RUNTIME_CLASS must be a DNS-1123 subdomain/)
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

  it("pulls the release's default images from SANDBOX_K8S_IMAGE_REGISTRY, leaving set images alone", () => {
    const { images } = readKubernetesSandboxSettings({
      INTERNAL_API_SECRET: SECRET,
      SANDBOX_K8S_RUNTIME_CLASS: 'gvisor',
      SANDBOX_K8S_IMAGE_REGISTRY: 'mirror.example.com:5000/sim/',
      SANDBOX_K8S_FUNCTION_IMAGE: 'ghcr.io/acme/function:1',
    })
    expect(images.agent).toMatch(
      /^mirror\.example\.com:5000\/sim\/simstudioai\/sandbox-agent:[0-9a-f]{16}$/
    )
    expect(images.pi).toMatch(
      /^mirror\.example\.com:5000\/sim\/simstudioai\/sandbox-pi:[0-9a-f]{16}$/
    )
    expect(images.function).toBe('ghcr.io/acme/function:1')
  })

  it('rejects a SANDBOX_K8S_IMAGE_REGISTRY that is not a registry path', () => {
    for (const registry of [
      'https://mirror.example.com',
      'mirror example',
      'mirror.example.com/sim:1',
    ]) {
      expect(() =>
        readKubernetesSandboxSettings({
          INTERNAL_API_SECRET: SECRET,
          SANDBOX_K8S_RUNTIME_CLASS: 'gvisor',
          SANDBOX_K8S_IMAGE_REGISTRY: registry,
        })
      ).toThrow(/SANDBOX_K8S_IMAGE_REGISTRY/)
    }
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
