import { type Principal, resolvePrincipalAuditAttribution } from '@sim/auth/principal'
import type { ApplicationOperation } from '@/lib/core/application/operation'

/**
 * Whether the app read something for the person using it. Pages ask for tables, skills, and
 * connections as they load, so opening one is not an attempt to reach them. A write, and any read
 * by a key or a connected app, is.
 */
export function isAppRead(principal: Principal, operation: ApplicationOperation): boolean {
  return (
    isAppRequest(principal, operation) &&
    (operation.oauthScope === 'api:read' ||
      ('minimumRole' in operation && operation.minimumRole === 'read'))
  )
}

/** {@link isAppRead}, corrected where the operation says whether pages make it as they load. */
export function isPageRead(principal: Principal, operation: ApplicationOperation): boolean {
  return operation.pageRead === undefined
    ? isAppRead(principal, operation)
    : operation.pageRead && isAppRequest(principal, operation)
}

function isAppRequest(principal: Principal, operation: ApplicationOperation): boolean {
  return principal.kind === 'session' && !('mutates' in operation && operation.mutates)
}

/** The usual audit attribution, without the id minted for each delegated call. */
export function namedCaller(principal: Principal): {
  actorId: string | null
  actorName?: string
  actor: object
} {
  const attribution = resolvePrincipalAuditAttribution(principal)
  const { actor } = attribution
  if (!('delegationId' in actor)) return attribution
  const { delegationId, ...sharedActor } = actor
  return { ...attribution, actor: sharedActor }
}
