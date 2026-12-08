import type { AdminPrincipal } from '@sim/auth/principal'

/** Request-local authority; never trust caller-supplied human attribution for service keys. */
const principals = new WeakMap<object, AdminPrincipal>()

/** Records the authenticated principal; the admin middleware calls this before the handler runs. */
export function setAdminRequestPrincipal(request: object, principal: AdminPrincipal): void {
  principals.set(request, principal)
}

/** Reads the principal recorded for this same request object, or undefined when none was. */
export function getAdminRequestPrincipal(request: object): AdminPrincipal | undefined {
  return principals.get(request)
}
