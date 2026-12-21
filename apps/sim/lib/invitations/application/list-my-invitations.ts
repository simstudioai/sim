import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { eq } from 'drizzle-orm'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { invitationOperations } from '@/lib/invitations/application/operations'
import {
  getInvitationJoinPreview,
  type InvitationWithGrants,
  listPendingInvitationsForInvitee,
} from '@/lib/invitations/core'

const logger = createLogger('ListMyInvitations')

/** Caps how many pooled connections one request can hold; a list is a handful of rows. */
const INVITATION_PREVIEW_CONCURRENCY = 4

type InvitationJoinPreview = Awaited<ReturnType<typeof getInvitationJoinPreview>>

interface MyInvitationsResult {
  invitations: Array<InvitationWithGrants & { joinPreview: InvitationJoinPreview | null }>
  withheldCount: number
}

/**
 * Pending invitations addressed to the caller, for the workspace switcher's Invitations section.
 * They are matched on the account's stored email, which a session can hold a stale copy of, and,
 * where email verification is enforced, withheld until that email is verified.
 */
export const listMyInvitations: OperationUseCase<
  typeof invitationOperations.listMine,
  Record<string, never>,
  MyInvitationsResult
> = {
  operation: invitationOperations.listMine,
  async execute({ principal }) {
    const userId = requirePrincipalSubjectUserId(principal)
    const [account] = await db
      .select({ email: user.email })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1)
    if (!account) throw new OrchestrationError('not_found', 'User not found')

    const { invitations, withheldCount } = await listPendingInvitationsForInvitee({
      userId,
      userEmail: account.email,
    })

    /**
     * Each row carries what accepting it will actually do, so the in-app list
     * can disclose the workspace migration and echo `disclosedWorkspaceIds` on
     * accept — the same consent contract the emailed `/invite` page honours.
     * Disclosure-only, so a preview failure degrades to `null` (the client
     * shows a generic notice) rather than hiding the invitation.
     *
     * Each preview issues up to three queries of its own, so a serial loop put
     * every one of them on the critical path of the switcher opening. The mapper
     * must stay total — `mapWithConcurrency` fails the whole batch on a throw.
     */
    const previews = await mapWithConcurrency(
      invitations,
      INVITATION_PREVIEW_CONCURRENCY,
      async (inv) => {
        try {
          return await getInvitationJoinPreview(userId, inv)
        } catch (previewError) {
          logger.warn('Failed to compute join preview for pending invitation', {
            invitationId: inv.id,
            error: previewError,
          })
          return null
        }
      }
    )

    return {
      invitations: invitations.map((inv, index) => ({ ...inv, joinPreview: previews[index] })),
      withheldCount,
    }
  },
}
