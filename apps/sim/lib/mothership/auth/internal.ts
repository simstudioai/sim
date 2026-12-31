import type { DelegatedPrincipal, OrganizationDelegatedPrincipal } from '@sim/auth/principal'
import { generateId } from '@sim/utils/id'
import type { NextRequest } from 'next/server'
import { InternalUnauthenticatedError } from '@/lib/api/server/routes/internal-json-route'
import {
  createTrustedCopilotPrincipal,
  createTrustedOrganizationCopilotPrincipal,
} from '@/lib/mothership/auth/application-delegation'
import { checkInternalApiKey } from '@/lib/mothership/request/http'

/**
 * The worker calls back for a turn Sim already admitted and reports no turn identity, so its
 * principals count the user's grants: refusing them would refuse Chat to a person whose Chat access
 * comes from a grant. What they decide stays within what admission allowed (Chat access) or is a
 * read: catalog listing, which execution rechecks under the turn's own authority, and a watched
 * run's log projection. A write a worker callback authorizes counts no grants (memory access).
 */
export const WORKER_TURN_IS_ACTING = true

/** Identity headers are assertions from the authenticated worker, never browser credentials. */
export function internalCopilotAuth(audience: string, options: { organization?: boolean } = {}) {
  return {
    async authenticate(
      request: NextRequest
    ): Promise<DelegatedPrincipal | OrganizationDelegatedPrincipal> {
      if (!checkInternalApiKey(request).success) throw new InternalUnauthenticatedError()
      const userId = request.headers.get('x-mothership-user-id')
      const workspaceId = request.headers.get('x-mothership-workspace-id')
      const organizationId = request.headers.get('x-mothership-organization-id')
      const chatId = request.headers.get('x-mothership-chat-id')
      if (!userId || Boolean(workspaceId) === Boolean(organizationId))
        throw new InternalUnauthenticatedError()
      if (organizationId) {
        if (!options.organization || !chatId) throw new InternalUnauthenticatedError()
        return createTrustedOrganizationCopilotPrincipal(
          {
            userId,
            userIsActing: WORKER_TURN_IS_ACTING,
            organizationId,
            chatId,
            delegationId: `worker:${generateId()}`,
          },
          { audience, ttlMs: 60_000 }
        )
      }
      return createTrustedCopilotPrincipal(
        {
          userId,
          userIsActing: WORKER_TURN_IS_ACTING,
          workspaceId: workspaceId!,
          ...(chatId ? { chatId } : {}),
          delegationId: `worker:${generateId()}`,
        },
        { audience, ttlMs: 60_000 }
      )
    },
  }
}
