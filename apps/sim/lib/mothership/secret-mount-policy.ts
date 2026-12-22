import { OrchestrationError } from '@/lib/core/orchestration/types'

type SecretMountScope = 'all' | 'selected'

export interface SecretMountPolicy {
  secretScope: SecretMountScope
  mountedSecrets: string[]
}

export const MAX_SECRET_MOUNT_NAMES = 100
export const MAX_SECRET_MOUNT_NAME_LENGTH = 1024

const DEFAULT_SECRET_MOUNT_POLICY: SecretMountPolicy = {
  secretScope: 'all',
  mountedSecrets: [],
}

/** Which secrets a Copilot turn's code may mount, and whose environment they resolve from. */
export interface TurnSecretAuthority {
  secretMountPolicy: SecretMountPolicy
  secretActorUserId: string | null
  /**
   * Whether the turn's user is the person acting, so their access grants count. False for a stand-in:
   * an unattributed inbox message, a Search chat, or a workflow block a schedule, webhook or API key
   * started.
   */
  userIsActing: boolean
}

/** No secrets, no actor and no grants: the authority of a turn whose admitted authority is unknown. */
export const NO_SECRET_AUTHORITY: TurnSecretAuthority = {
  secretMountPolicy: { secretScope: 'selected', mountedSecrets: [] },
  secretActorUserId: null,
  userIsActing: false,
}

interface SecretMountPolicyInput {
  secretScope?: unknown
  mountedSecrets?: unknown
}

function normalizeSecretNames(value: unknown): string[] {
  if (!Array.isArray(value)) return []

  const names = new Set<string>()
  for (const candidate of value) {
    if (typeof candidate !== 'string') continue
    const name = candidate.trim()
    if (name) names.add(name)
  }
  return [...names]
}

/**
 * Normalizes persisted or legacy policy data. A missing scope uses the backwards-compatible
 * `all` policy; an explicit invalid scope fails closed. Selected policies keep a canonical,
 * de-duplicated names-only allowlist.
 */
export function normalizeSecretMountPolicy(
  input?: SecretMountPolicyInput | null
): SecretMountPolicy {
  if (input?.secretScope === undefined || input.secretScope === 'all') {
    return { ...DEFAULT_SECRET_MOUNT_POLICY }
  }

  if (input.secretScope !== 'selected') {
    return { secretScope: 'selected', mountedSecrets: [] }
  }

  return {
    secretScope: 'selected',
    mountedSecrets: normalizeSecretNames(input.mountedSecrets),
  }
}

/**
 * Applies a normalized headless allowlist to explicitly referenced secret
 * names. A selected policy denies the whole request when any reference is not
 * listed so code never runs with a surprising partial environment.
 */
export function applySecretMountPolicy(
  requestedNames: readonly string[],
  input?: SecretMountPolicyInput | null
): string[] {
  const policy = normalizeSecretMountPolicy(input)
  const requested = normalizeSecretNames(requestedNames)
  if (policy.secretScope === 'all') return requested

  const allowed = new Set(policy.mountedSecrets)
  const denied = requested.filter((name) => !allowed.has(name))
  if (denied.length > 0) {
    throw new OrchestrationError(
      'forbidden',
      `Secret access is not allowed for: ${denied.join(', ')}`
    )
  }

  return requested
}

/**
 * Filters secret-name discovery surfaces to the names visible under a mount policy.
 * Unlike {@link applySecretMountPolicy}, this does not reject inaccessible names because
 * inventory generation starts from the complete workspace catalog.
 */
export function filterSecretNamesByMountPolicy(
  availableNames: readonly string[],
  input?: SecretMountPolicyInput | null
): string[] {
  const policy = normalizeSecretMountPolicy(input)
  const available = normalizeSecretNames(availableNames)
  if (policy.secretScope === 'all') return available

  const allowed = new Set(policy.mountedSecrets)
  return available.filter((name) => allowed.has(name))
}
