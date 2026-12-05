import { AsyncLocalStorage } from 'node:async_hooks'
import { env } from '@/lib/core/config/env'
import { isOutboundRoutingEnabled, resolveOutboundRoute } from '@/lib/core/network/config.server'
import { OutboundRoutingError } from '@/lib/core/network/routing'

interface OutboundScope {
  readonly organizationId: string | null
}

const storage = new AsyncLocalStorage<OutboundScope>()

/**
 * Established by authorized operations or jobs after loading canonical ownership.
 * Null means a verified personal workspace or platform operation. Never pass a requested organization.
 */
export function runWithOutboundOrganization<T>(organizationId: string | null, run: () => T): T {
  if (!isOutboundRoutingEnabled() && env.OUTBOUND_REQUEST_LIMITS === undefined) return run()
  if (organizationId !== null && (typeof organizationId !== 'string' || !organizationId)) {
    throw new OutboundRoutingError('MISSING_SCOPE')
  }
  return storage.run(Object.freeze({ organizationId }), run)
}

/** Canonical scope established by an authorized operation, independent of routing policy. */
export function currentOutboundOrganization(): string | null | undefined {
  return storage.getStore()?.organizationId
}

/** Resolves current policy per operation, rather than freezing policy for a long-running job. */
export function resolveCurrentOutboundRoute() {
  return resolveOutboundRoute(storage.getStore()?.organizationId)
}

/** Captures only the outbound scope for deferred callbacks; route policy is still read per call. */
export function captureOutboundScope(): <T>(run: () => T) => T {
  const scope = storage.getStore()
  return <T>(run: () => T): T => (scope ? storage.run(scope, run) : storage.exit(run))
}

/**
 * Captures the outbound scope for a long-lived object whose callbacks may run from a context
 * with no scope (e.g. an abort listener fired by a timer). A scope current at call time wins,
 * so a pooled object never pins its creator's organization; with neither, the call fails
 * closed as usual.
 */
export function captureOutboundScopeFallback(): <T>(run: () => T) => T {
  const scope = storage.getStore()
  return <T>(run: () => T): T => (scope && !storage.getStore() ? storage.run(scope, run) : run())
}
