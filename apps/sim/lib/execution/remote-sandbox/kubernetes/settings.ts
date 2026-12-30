import type { V1Toleration } from '@kubernetes/client-node'
import {
  KUBERNETES_NAMESPACE_PATTERN,
  KUBERNETES_NETWORK_GATE_MODES,
  KUBERNETES_RUNTIME_CLASS_PATTERN,
  kubernetesQuantityValue,
} from '@sim/deployment-config/env-capabilities'
import { isTruthyEnv } from '@sim/utils/coerce'
import { stripTrailingSlashes } from '@sim/utils/string'
import { z } from 'zod'
import type { env } from '@/lib/core/config/env'
import { KubernetesSandboxConfigError } from '@/lib/execution/remote-sandbox/kubernetes/errors'
import publishedImages from '@/lib/execution/remote-sandbox/kubernetes/images.generated.json'
import type { SandboxKind } from '@/lib/execution/remote-sandbox/types'

/** The environment the Kubernetes provider reads; a subset of the app's validated env. */
type KubernetesSandboxEnv = Pick<
  typeof env,
  | 'INTERNAL_API_SECRET'
  | 'SANDBOX_K8S_NAMESPACE'
  | 'SANDBOX_K8S_RUNTIME_CLASS'
  | 'SANDBOX_K8S_ALLOW_UNISOLATED'
  | 'SANDBOX_K8S_NETWORK_GATE'
  | 'SANDBOX_K8S_AGENT_IMAGE'
  | 'SANDBOX_K8S_FUNCTION_IMAGE'
  | 'SANDBOX_K8S_PI_IMAGE'
  | 'SANDBOX_K8S_MOTHERSHIP_IMAGE'
  | 'SANDBOX_K8S_DOC_IMAGE'
  | 'SANDBOX_K8S_IMAGE_REGISTRY'
  | 'SANDBOX_K8S_CPU'
  | 'SANDBOX_K8S_MEMORY'
  | 'SANDBOX_K8S_EPHEMERAL_STORAGE'
  | 'SANDBOX_K8S_NODE_SELECTOR'
  | 'SANDBOX_K8S_TOLERATIONS'
  | 'SANDBOX_K8S_IMAGE_PULL_SECRET'
  | 'SANDBOX_K8S_TRUSTED_RUNTIME_HANDLERS'
>

interface KubernetesSandboxResources {
  cpu: string
  memory: string
  ephemeralStorage: string
}

/**
 * How sandbox pods are isolated from the node: an isolating RuntimeClass, or the operator's
 * explicit acceptance of a shared kernel (optionally still under a RuntimeClass).
 */
type KubernetesSandboxIsolation =
  | { allowUnisolated: true; runtimeClassName?: string }
  | { allowUnisolated: false; runtimeClassName: string }

/**
 * What must be seen before a new sandbox runs code: its NetworkPolicy enforced both ways
 * (`enforce`), only on the way in (`ingress`), or nothing (`off`).
 */
export type NetworkGateMode = (typeof KUBERNETES_NETWORK_GATE_MODES)[number]

/** Everything the provider needs to place a sandbox pod, resolved from the environment. */
export type KubernetesSandboxSettings = KubernetesSandboxIsolation & {
  namespace: string
  networkGate: NetworkGateMode
  /**
   * RuntimeClass handlers the operator vouches for as isolating, beyond the ones Sim recognises
   * (a custom microVM runtime, say).
   */
  trustedRuntimeHandlers: string[]
  images: {
    agent: string
    function: string
    pi: string
    mothership?: string
    doc?: string
  }
  /** Limits; requests are half of each. */
  resources: KubernetesSandboxResources
  nodeSelector?: Record<string, string>
  tolerations?: V1Toleration[]
  imagePullSecret?: string
  /** The app's shared internal secret; sandbox agent tokens are derived from it. */
  tokenSecret: string
}

const DEFAULT_NAMESPACE = 'sim-sandboxes'
const DEFAULT_RESOURCES: KubernetesSandboxResources = {
  cpu: '1',
  memory: '2Gi',
  ephemeralStorage: '4Gi',
}

const tolerationsSchema = z.array(
  z.object({
    key: z.string().optional(),
    operator: z.enum(['Exists', 'Equal']).optional(),
    value: z.string().optional(),
    effect: z.enum(['NoSchedule', 'PreferNoSchedule', 'NoExecute']).optional(),
    tolerationSeconds: z.number().int().optional(),
  })
)

const nodeSelectorSchema = z.record(z.string(), z.string())

/**
 * Half of a resource limit, for the request that pairs with it: CPU in whole milli-cores, bytes
 * rounded up to a whole byte, and never below one of either, so the request is always a valid,
 * non-zero quantity. The API server rounds a limit finer than that up to the same unit, so the
 * floor never makes a request exceed its limit.
 */
export function halfQuantity(quantity: string, unit: 'cpu' | 'bytes'): string {
  const value = kubernetesQuantityValue(quantity)
  if (value === null) throw new Error(`Invalid Kubernetes quantity: ${quantity}`)
  // Rounded to whole units before halving, so binary-fraction noise (0.3 * 1000) cannot add one.
  const units = unit === 'cpu' ? Math.round(value * 1000) : Math.round(value)
  const half = Math.max(1, Math.ceil(units / 2))
  return unit === 'cpu' ? `${half}m` : String(half)
}

function readQuantity(name: string, value: string | undefined, fallback: string): string {
  const quantity = value?.trim() || fallback
  const parsed = kubernetesQuantityValue(quantity)
  if (parsed === null || parsed <= 0) {
    throw new KubernetesSandboxConfigError(
      `${name} must be a positive Kubernetes quantity such as ${fallback}, not "${quantity}".`
    )
  }
  return quantity
}

function readJson<T>(name: string, value: string | undefined, schema: z.ZodType<T>): T | undefined {
  const raw = value?.trim()
  if (!raw) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new KubernetesSandboxConfigError(`${name} is not valid JSON.`)
  }
  const result = schema.safeParse(parsed)
  if (!result.success) {
    throw new KubernetesSandboxConfigError(
      `${name} has the wrong shape: ${result.error.issues[0]?.message ?? 'invalid value'}.`
    )
  }
  return result.data
}

function optional(value: string | undefined): string | undefined {
  return value?.trim() || undefined
}

function readNamespace(value: string | undefined): string {
  const namespace = optional(value) ?? DEFAULT_NAMESPACE
  if (!KUBERNETES_NAMESPACE_PATTERN.test(namespace)) {
    throw new KubernetesSandboxConfigError(
      `SANDBOX_K8S_NAMESPACE must be a DNS-1123 label (at most 63 lowercase letters, digits, or hyphens, starting and ending with a letter or digit), not "${namespace}".`
    )
  }
  return namespace
}

/** A registry host with an optional port and path, as Helm's `global.imageRegistry` spells it. */
const IMAGE_REGISTRY_PATTERN = /^[A-Za-z0-9.-]+(:[0-9]+)?(\/[a-z0-9._-]+)*$/

function readImageRegistry(value: string | undefined): string | undefined {
  const raw = optional(value)
  if (raw === undefined) return undefined
  const registry = stripTrailingSlashes(raw)
  if (!IMAGE_REGISTRY_PATTERN.test(registry)) {
    throw new KubernetesSandboxConfigError(
      `SANDBOX_K8S_IMAGE_REGISTRY must be a registry host with an optional port and path, such as registry.example.com/sim, not "${raw}".`
    )
  }
  return registry
}

/**
 * A published image reference (`ghcr.io/<repository>:<tag>`) moved to `registry`, keeping its
 * repository and tag, so a mirror holds the release's images under their published paths.
 */
function publishedImage(reference: string, registry: string | undefined): string {
  return registry ? `${registry}/${reference.slice(reference.indexOf('/') + 1)}` : reference
}

function readIsolation(values: KubernetesSandboxEnv): KubernetesSandboxIsolation {
  const runtimeClassName = optional(values.SANDBOX_K8S_RUNTIME_CLASS)
  if (runtimeClassName && !KUBERNETES_RUNTIME_CLASS_PATTERN.test(runtimeClassName)) {
    throw new KubernetesSandboxConfigError(
      `SANDBOX_K8S_RUNTIME_CLASS must be a DNS-1123 subdomain (lowercase letters, digits, hyphens, and dots), not "${runtimeClassName}".`
    )
  }
  if (isTruthyEnv(values.SANDBOX_K8S_ALLOW_UNISOLATED)) {
    return { allowUnisolated: true, ...(runtimeClassName ? { runtimeClassName } : {}) }
  }
  if (!runtimeClassName) {
    throw new KubernetesSandboxConfigError(
      'Kubernetes sandboxes need an isolating RuntimeClass: set SANDBOX_K8S_RUNTIME_CLASS to a gVisor, Kata, or microVM class. To run untrusted code on the node kernel instead, set SANDBOX_K8S_ALLOW_UNISOLATED=true.'
    )
  }
  return { allowUnisolated: false, runtimeClassName }
}

function readNetworkGate(value: string | undefined): NetworkGateMode {
  const raw = optional(value) ?? 'enforce'
  const mode = KUBERNETES_NETWORK_GATE_MODES.find((candidate) => candidate === raw)
  if (!mode) {
    throw new KubernetesSandboxConfigError(
      `SANDBOX_K8S_NETWORK_GATE must be ${KUBERNETES_NETWORK_GATE_MODES.join(', ')}, not "${raw}".`
    )
  }
  return mode
}

/**
 * Resolves and validates the provider's settings. Throws {@link KubernetesSandboxConfigError}
 * naming the variable to fix, including when no isolating RuntimeClass is set and the operator
 * has not opted into shared-kernel sandboxes.
 */
export function readKubernetesSandboxSettings(
  values: KubernetesSandboxEnv
): KubernetesSandboxSettings {
  const isolation = readIsolation(values)
  const registry = readImageRegistry(values.SANDBOX_K8S_IMAGE_REGISTRY)
  const mothership = optional(values.SANDBOX_K8S_MOTHERSHIP_IMAGE)
  const doc = optional(values.SANDBOX_K8S_DOC_IMAGE)
  const nodeSelector = readJson(
    'SANDBOX_K8S_NODE_SELECTOR',
    values.SANDBOX_K8S_NODE_SELECTOR,
    nodeSelectorSchema
  )
  const tolerations = readJson(
    'SANDBOX_K8S_TOLERATIONS',
    values.SANDBOX_K8S_TOLERATIONS,
    tolerationsSchema
  )
  const imagePullSecret = optional(values.SANDBOX_K8S_IMAGE_PULL_SECRET)
  const trustedRuntimeHandlers = (values.SANDBOX_K8S_TRUSTED_RUNTIME_HANDLERS ?? '')
    .split(',')
    .map((handler) => handler.trim())
    .filter(Boolean)
  return {
    ...isolation,
    namespace: readNamespace(values.SANDBOX_K8S_NAMESPACE),
    networkGate: readNetworkGate(values.SANDBOX_K8S_NETWORK_GATE),
    trustedRuntimeHandlers,
    images: {
      agent:
        optional(values.SANDBOX_K8S_AGENT_IMAGE) ?? publishedImage(publishedImages.agent, registry),
      function:
        optional(values.SANDBOX_K8S_FUNCTION_IMAGE) ??
        publishedImage(publishedImages.function, registry),
      pi: optional(values.SANDBOX_K8S_PI_IMAGE) ?? publishedImage(publishedImages.pi, registry),
      ...(mothership ? { mothership } : {}),
      ...(doc ? { doc } : {}),
    },
    resources: {
      cpu: readQuantity('SANDBOX_K8S_CPU', values.SANDBOX_K8S_CPU, DEFAULT_RESOURCES.cpu),
      memory: readQuantity(
        'SANDBOX_K8S_MEMORY',
        values.SANDBOX_K8S_MEMORY,
        DEFAULT_RESOURCES.memory
      ),
      ephemeralStorage: readQuantity(
        'SANDBOX_K8S_EPHEMERAL_STORAGE',
        values.SANDBOX_K8S_EPHEMERAL_STORAGE,
        DEFAULT_RESOURCES.ephemeralStorage
      ),
    },
    ...(nodeSelector ? { nodeSelector } : {}),
    ...(tolerations ? { tolerations } : {}),
    ...(imagePullSecret ? { imagePullSecret } : {}),
    tokenSecret: values.INTERNAL_API_SECRET,
  }
}

/** The env var that sets each kind's image, for operator-facing errors. */
const IMAGE_VARIABLE: Record<SandboxKind, string> = {
  code: 'SANDBOX_K8S_FUNCTION_IMAGE',
  shell: 'SANDBOX_K8S_FUNCTION_IMAGE',
  pi: 'SANDBOX_K8S_PI_IMAGE',
  mothership: 'SANDBOX_K8S_MOTHERSHIP_IMAGE',
  doc: 'SANDBOX_K8S_DOC_IMAGE',
}

/** Names the variable that sets `kind`'s image, so a failed pull can say what to fix. */
export function imageVariableFor(kind: SandboxKind): string {
  return IMAGE_VARIABLE[kind]
}

/**
 * The image a sandbox of `kind` runs. `code` and `shell` share the Function image, and only they
 * accept a caller's `imageRef`: Mothership, doc, and Pi keep their vetted images unconditionally.
 * Mothership and doc have no published default, so an unset image fails closed.
 */
export function imageFor(
  kind: SandboxKind,
  settings: KubernetesSandboxSettings,
  imageRef?: string
): string {
  if (kind === 'code' || kind === 'shell') return imageRef ?? settings.images.function
  if (kind === 'pi') return settings.images.pi
  const image = settings.images[kind]
  if (!image) {
    throw new KubernetesSandboxConfigError(
      `The ${kind === 'doc' ? 'document compiler' : 'Mothership'} sandbox is not configured on Kubernetes (${IMAGE_VARIABLE[kind]} is unset).`
    )
  }
  return image
}
