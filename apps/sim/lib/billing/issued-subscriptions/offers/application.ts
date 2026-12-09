import type { AdminPrincipal, Principal, SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { foldedEmail, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { normalizeEmail } from '@sim/utils/string'
import { eq } from 'drizzle-orm'
import type { AdminSubscriptionOffer } from '@/lib/api/contracts/v1/admin/subscription-offers'
import {
  type AcceptSubscriptionOfferFailure,
  acceptSubscriptionOffer,
  getSubscriptionOfferDetails,
  type SubscriptionOfferDetails,
} from '@/lib/billing/issued-subscriptions/offers/claim'
import {
  findOpenSubscriptionOffersForEmail,
  type IssuedSubscriptionOffer,
  issueSubscriptionOffers,
  listSubscriptionOffers,
  resendSubscriptionOffer,
  reviewSubscriptionOffer,
  revokeSubscriptionOffer,
  type SubscriptionOfferActor,
  SubscriptionOfferNotFoundError,
} from '@/lib/billing/issued-subscriptions/offers/issue'
import {
  adminSubscriptionOfferOperations,
  subscriptionOfferOperations,
} from '@/lib/billing/issued-subscriptions/offers/operations'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const logger = createLogger('SubscriptionOfferApplication')

/** An accept the offer's checks refused; the offer is left as it was. */
export class SubscriptionOfferAcceptRefusedError extends Error {
  constructor(
    readonly kind: AcceptSubscriptionOfferFailure,
    readonly detail?: string
  ) {
    super(detail ?? kind)
    this.name = 'SubscriptionOfferAcceptRefusedError'
  }
}

function requireSession(principal: Principal): SessionPrincipal {
  if (principal.kind !== 'session') {
    throw new OrchestrationError('forbidden', 'Session authentication required')
  }
  return principal
}

/** The claimant's account as it is now, rather than as the session cookie remembers it. */
async function loadClaimant(principal: SessionPrincipal) {
  const [account] = await db
    .select({ email: user.email, name: user.name, emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.id, principal.userId))
    .limit(1)
  if (!account) throw new OrchestrationError('unauthorized', 'Account no longer exists')
  return account
}

/** The offer's claim page view, for its recipient. */
export const viewSubscriptionOffer: OperationUseCase<
  typeof subscriptionOfferOperations.view,
  { offerId: string; token: string | null },
  SubscriptionOfferDetails
> = {
  operation: subscriptionOfferOperations.view,
  async execute({ principal, input }) {
    const session = requireSession(principal)
    const account = await loadClaimant(session)
    const details = await getSubscriptionOfferDetails({
      offerId: input.offerId,
      token: input.token,
      userId: session.userId,
      userEmail: account.email,
    })
    if (!details) throw new SubscriptionOfferNotFoundError()
    return details
  },
}

/** Claims the offer for the signed-in recipient; a refusal throws and leaves the offer open. */
export const claimSubscriptionOffer: OperationUseCase<
  typeof subscriptionOfferOperations.accept,
  { offerId: string; token: string | null; workspaceIds: string[] },
  { organizationId: string | null; redirectPath: string }
> = {
  operation: subscriptionOfferOperations.accept,
  async execute({ principal, input }) {
    const session = requireSession(principal)
    const account = await loadClaimant(session)
    const result = await acceptSubscriptionOffer({
      offerId: input.offerId,
      token: input.token,
      userId: session.userId,
      userEmail: account.email,
      userName: account.name,
      workspaceIds: input.workspaceIds,
    })
    if (!result.success) {
      logger.warn('Subscription offer claim rejected', {
        offerId: input.offerId,
        reason: result.kind,
      })
      throw new SubscriptionOfferAcceptRefusedError(result.kind, result.message)
    }
    return { organizationId: result.offer.organizationId, redirectPath: result.redirectPath }
  },
}

/**
 * Open offers addressed to the caller, for the banner. Only a verified email sees them, since
 * claiming without the link relies on it.
 */
export const listPendingSubscriptionOffers: OperationUseCase<
  typeof subscriptionOfferOperations.listPending,
  Record<string, never>,
  { offers: Awaited<ReturnType<typeof findOpenSubscriptionOffersForEmail>> }
> = {
  operation: subscriptionOfferOperations.listPending,
  async execute({ principal }) {
    const account = await loadClaimant(requireSession(principal))
    if (!account.emailVerified) return { offers: [] }
    return { offers: await findOpenSubscriptionOffersForEmail(account.email) }
  },
}

function requireAdmin(principal: Principal, access: 'read' | 'write'): AdminPrincipal {
  if (principal.kind !== 'admin') {
    throw new OrchestrationError('forbidden', 'Admin credential required')
  }
  if (access === 'write' && principal.access !== 'write') {
    throw new OrchestrationError('forbidden', 'Full Admin access required')
  }
  return principal
}

/**
 * Who the offer records as acting: the asserted dashboard human when that is a known account,
 * otherwise the credential itself. Attribution, not authority.
 */
async function resolveOfferActor(principal: AdminPrincipal): Promise<SubscriptionOfferActor> {
  if (principal.credential.kind === 'service') {
    return {
      id: null,
      name: `Admin service credential ${principal.credential.credentialId}`,
      email: null,
    }
  }
  const email = principal.credential.humanEmail
    ? normalizeEmail(principal.credential.humanEmail)
    : ''
  if (!email) return { id: null, name: 'Admin API', email: null }
  const [admin] = await db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(user)
    .where(eq(foldedEmail(user.email), email))
    .limit(1)
  return admin ?? { id: null, name: 'Admin Panel', email }
}

type IssueOffersInput = Parameters<typeof issueSubscriptionOffers>[0]['offers']

export const issueSubscriptionOffersUseCase: OperationUseCase<
  typeof adminSubscriptionOfferOperations.issue,
  { offers: IssueOffersInput },
  { offers: IssuedSubscriptionOffer[] }
> = {
  operation: adminSubscriptionOfferOperations.issue,
  async execute({ principal, input }) {
    const admin = requireAdmin(principal, adminSubscriptionOfferOperations.issue.access)
    const offers = await issueSubscriptionOffers({
      offers: input.offers,
      actor: await resolveOfferActor(admin),
    })
    return { offers }
  },
}

export const reviewSubscriptionOfferUseCase: OperationUseCase<
  typeof adminSubscriptionOfferOperations.review,
  Parameters<typeof reviewSubscriptionOffer>[0],
  Awaited<ReturnType<typeof reviewSubscriptionOffer>>
> = {
  operation: adminSubscriptionOfferOperations.review,
  async execute({ principal, input }) {
    requireAdmin(principal, adminSubscriptionOfferOperations.review.access)
    return reviewSubscriptionOffer(input)
  },
}

export const listSubscriptionOffersUseCase: OperationUseCase<
  typeof adminSubscriptionOfferOperations.list,
  Parameters<typeof listSubscriptionOffers>[0],
  Awaited<ReturnType<typeof listSubscriptionOffers>>
> = {
  operation: adminSubscriptionOfferOperations.list,
  async execute({ principal, input }) {
    requireAdmin(principal, adminSubscriptionOfferOperations.list.access)
    return listSubscriptionOffers(input)
  },
}

export const revokeSubscriptionOfferUseCase: OperationUseCase<
  typeof adminSubscriptionOfferOperations.revoke,
  { offerId: string },
  AdminSubscriptionOffer
> = {
  operation: adminSubscriptionOfferOperations.revoke,
  async execute({ principal, input }) {
    const admin = requireAdmin(principal, adminSubscriptionOfferOperations.revoke.access)
    return revokeSubscriptionOffer(input.offerId, await resolveOfferActor(admin))
  },
}

export const resendSubscriptionOfferUseCase: OperationUseCase<
  typeof adminSubscriptionOfferOperations.resend,
  { offerId: string },
  Awaited<ReturnType<typeof resendSubscriptionOffer>>
> = {
  operation: adminSubscriptionOfferOperations.resend,
  async execute({ principal, input }) {
    const admin = requireAdmin(principal, adminSubscriptionOfferOperations.resend.access)
    return resendSubscriptionOffer(input.offerId, await resolveOfferActor(admin))
  },
}
