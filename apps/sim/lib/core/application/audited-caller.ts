import { type Principal, resolvePrincipalAuditAttribution } from '@sim/auth/principal'
import type { ApplicationOperation } from '@/lib/core/application/operation'

/**
 * Whether a page only asked for something as it loaded. Pages ask for tables, skills, and
 * connections, so opening one is not an attempt to reach them. A write, a download, and any read by
 * a key or a connected app, is.
 */
export function isPageRead(principal: Principal, operation: ApplicationOperation): boolean {
  return (
    principal.kind === 'session' &&
    !('mutates' in operation && operation.mutates) &&
    (operation.pageRead ??
      (operation.oauthScope === 'api:read' ||
        ('minimumRole' in operation && operation.minimumRole === 'read')))
  )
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
