import type { NextRequest } from 'next/server'
import { resolveAdminActor } from '@/lib/admin/actor'
import { getAdminRequestPrincipal } from '@/lib/admin/credentials/request-principal'
import type { AdminMutationActor } from '@/lib/admin/dashboard'

export async function getAdminAuditActor(request: NextRequest): Promise<AdminMutationActor> {
  return resolveAdminActor(
    getAdminRequestPrincipal(request)?.credential,
    request.headers.get('x-admin-email')
  )
}
