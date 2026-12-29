import type { ExecutionResumer, SlackAsk } from '@/executor/types'

/**
 * How a run knows the person it acts for:
 * - `run_principal`: the Sim user the run executes as (a session, personal API key or OAuth app).
 * - `slack_ask`: the member who asked a customer's own Slack bot, confirmed with Slack.
 * - `chat_sso`: the signed-in visitor of a deployed chat with SSO access.
 */
export type RunPersonProof = 'run_principal' | 'slack_ask' | 'chat_sso'

/**
 * The evidence a borrowed proof needs, recorded only where the run enters Sim (the Slack webhook
 * and the deployed chat route) and never from API input, workflow input or a delegation token.
 * `run_principal` needs none: the principal is its proof.
 */
export type RunPersonClaim =
  { proof: 'slack_ask'; ask: SlackAsk } | { proof: 'chat_sso'; userId: string }

/** The Slack message a customer's own bot received; only the Slack webhook ingress calls this. */
export function slackAskClaim(ask: SlackAsk | undefined): RunPersonClaim | undefined {
  return ask ? { proof: 'slack_ask', ask } : undefined
}

/** The signed-in visitor of an SSO chat; only the deployed chat route calls this. */
export function chatSsoClaim(userId: string | undefined): RunPersonClaim | undefined {
  return userId ? { proof: 'chat_sso', userId } : undefined
}

/**
 * The claim a run's metadata carries. A run paused before claims were one field stored them as
 * `slackAsk` or `chatVisitorUserId`, so those still read as the same claim when it resumes.
 */
export function readRunPersonClaim(metadata: {
  personClaim?: RunPersonClaim
  slackAsk?: SlackAsk
  chatVisitorUserId?: string
}): RunPersonClaim | undefined {
  if (metadata.personClaim) return metadata.personClaim
  if (metadata.slackAsk) return { proof: 'slack_ask', ask: metadata.slackAsk }
  if (metadata.chatVisitorUserId) return { proof: 'chat_sso', userId: metadata.chatVisitorUserId }
  return undefined
}

/**
 * The same claim in the fields a worker from before `personClaim` reads and writes back. A paused
 * run carries both, so a worker still on the previous release that pauses it again during a deploy
 * keeps its person for the next resume instead of dropping a field it does not know.
 */
export function legacyRunPersonFields(claim: RunPersonClaim | undefined): {
  slackAsk?: SlackAsk
  chatVisitorUserId?: string
} {
  if (claim?.proof === 'slack_ask') return { slackAsk: claim.ask }
  if (claim?.proof === 'chat_sso') return { chatVisitorUserId: claim.userId }
  return {}
}

/**
 * Whether a resumer is anyone but the run's own Sim user. A run acting for someone it borrowed (a
 * Slack asker or a chat visitor) has no Sim user of its own, so every resumer is foreign to it.
 */
export function isForeignResumer(
  resumer: ExecutionResumer,
  runUserId: string | undefined
): boolean {
  return runUserId === undefined || resumer.subjectUserId !== runUserId
}
