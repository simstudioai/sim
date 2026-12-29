import {
  type BoundWorkflowExecutionDelegatedPrincipal,
  PrincipalSubjectUserRequiredError,
  requirePrincipalSubjectUserId,
  resolvePrincipalSubject,
} from '@sim/auth/principal'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { isForeignResumer, type RunPersonProof } from '@/lib/internal/principals/run-person-claim'
import { requireSlackAskerUserId } from '@/lib/internal/principals/slack-asker'
import { requireActableMember } from '@/lib/internal/principals/standing'
import type { ExecutorDelegationOrigin } from '@/executor/types'

/** The person a run acts for, and how Sim knows them. */
interface RunPerson {
  userId: string
  proof: RunPersonProof
}

/** Organization Search acts as whoever the run is for, including a deployed chat's visitor. */
export const ORGANIZATION_SEARCH_PERSONS: readonly RunPersonProof[] = [
  'run_principal',
  'slack_ask',
  'chat_sso',
]

/** Get Asker's Account hands the workflow an account, which a chat visitor never agreed to. */
export const ASKER_ACCOUNT_PERSONS: readonly RunPersonProof[] = ['run_principal', 'slack_ask']

/**
 * A run resumed by someone other than the person who started it. Organization reads act as that
 * person, so a resume by another member or a workspace API key cannot steer them.
 */
class ExecutorResumedByAnotherError extends OrchestrationError {
  constructor() {
    super(
      'forbidden',
      'This tool acts as the person who started the run, and this run was resumed by someone else'
    )
  }
}

/** A deployed chat's run resumed by hand, which is refused whoever resumed it, as for a Slack run. */
class ExecutorChatResumedByHandError extends OrchestrationError {
  constructor() {
    super(
      'forbidden',
      'This tool acts as the person chatting, and it cannot act as them after someone resumes the run by hand'
    )
  }
}

/** A deployed chat whose visitor Sim does not know: any chat without SSO access. */
class ExecutorChatVisitorUnknownError extends OrchestrationError {
  constructor() {
    super(
      'forbidden',
      'This acts as the person chatting, and this chat does not know who that is. It works only in chats with SSO access, for visitors signed in to Sim with a verified email.'
    )
  }
}

/**
 * The person a run acts for, under the operation's policy of which proofs it `accepts`:
 * 1. The proof follows from the run's principal: a Slack sender is `slack_ask`, a deployed chat is
 *    `chat_sso`, and anything else is `run_principal`.
 * 2. A proof the operation does not accept is refused as a run with no person.
 * 3. A run resumed by hand keeps acting only if its own Sim user resumed it; a borrowed person never
 *    survives a manual resume, and a timer resume, which records no resumer, changes nothing.
 * 4. A borrowed person must have proof (Slack's confirmation, or the chat's SSO visitor), and must
 *    pass {@link requireActableMember} on every call. The run's own person already passed the ban
 *    and suspension gate where the run was admitted or resumed.
 */
export async function resolveRunPerson({
  bound,
  origin,
  organizationId,
  accepts,
}: {
  bound: BoundWorkflowExecutionDelegatedPrincipal
  origin: Pick<ExecutorDelegationOrigin, 'principal' | 'resumedBy' | 'personClaim'>
  organizationId: string
  accepts: readonly RunPersonProof[]
}): Promise<RunPerson> {
  const subject = resolvePrincipalSubject(bound)
  const slackSender =
    subject?.kind === 'external_user' && subject.provider === 'slack' ? subject : undefined
  const chat = origin.principal?.kind === 'system' && origin.principal.serviceId === 'chat'
  const proof: RunPersonProof = slackSender ? 'slack_ask' : chat ? 'chat_sso' : 'run_principal'
  if (!accepts.includes(proof)) throw new PrincipalSubjectUserRequiredError(bound.kind)

  // actorless-unsupported: organization reads act as the run's person; a run without one is refused with subject_user_required, never given another member's access.
  const runUserId = proof === 'run_principal' ? requirePrincipalSubjectUserId(bound) : undefined
  if (origin.resumedBy && isForeignResumer(origin.resumedBy, runUserId))
    throw proof === 'chat_sso'
      ? new ExecutorChatResumedByHandError()
      : new ExecutorResumedByAnotherError()
  if (runUserId) return { userId: runUserId, proof }

  const claim = origin.personClaim
  let userId: string
  if (slackSender) {
    userId = await requireSlackAskerUserId(
      slackSender,
      claim?.proof === 'slack_ask' ? claim.ask : undefined,
      { workspaceId: bound.workspaceId, organizationId }
    )
  } else {
    if (claim?.proof !== 'chat_sso') throw new ExecutorChatVisitorUnknownError()
    userId = claim.userId
  }
  await requireActableMember(
    userId,
    organizationId,
    slackSender ? 'The person asking' : 'The person chatting'
  )
  return { userId, proof }
}
