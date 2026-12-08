import type { AdminPrincipal } from '@sim/auth/principal'

/** Request-local authority; never trust caller-supplied human attribution for service keys. */
const principals = new WeakMap<object, AdminPrincipal>()
export function setAdminRequestPrincipal(request: object, principal: AdminPrincipal): void {
  principals.set(request, principal)
}
export function getAdminRequestPrincipal(request: object): AdminPrincipal | undefined {
  return principals.get(request)
}
