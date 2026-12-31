import type {
  BatchInvitationResult,
  InvitationBlockedReason,
} from '@/lib/api/contracts/invitations'

/**
 * Human-readable copy for invitation accept/decline failures. The accept and
 * reject routes return `{ error: <kind> }` where `<kind>` is a machine code
 * (e.g. `no-seats-available`); `requestJson` surfaces that raw code as the
 * thrown error's `message`. In-app surfaces (the workspace-switcher
 * invitations modal) map the code through here so users see a sentence, not a
 * kebab-case token. The full-page `/invite` flow has its own richer map (with
 * retry/auth affordances); this is the message-only slice for the in-app path.
 * Every reason an invitation can be blocked for has its line, so the invite page never falls back.
 */
const INVITATION_ERROR_MESSAGES: Record<string, string> & Record<InvitationBlockedReason, string> =
  {
    'not-found': 'This invitation is invalid or unavailable.',
    'invalid-token': 'This invitation link is invalid or has already been used.',
    expired: 'This invitation has expired. Ask for a new one.',
    'already-processed': 'This invitation has already been accepted or declined.',
    'email-mismatch': 'This invitation was sent to a different email address.',
    'email-not-verified': 'Verify your email address to respond to this invitation.',
    'already-in-organization': "You're already in an organization. Leave it before accepting.",
    'search-only-member':
      "You have Search-only access here, so you can't join its workspaces. Ask an admin for Platform access, then accept again.",
    'no-seats-available':
      'This organization has no seats left. Ask an admin to add seats, then try again.',
    'upgrade-required':
      'The workspace owner needs an active paid plan before you can join. Ask them to upgrade, then try again.',
    'external-requires-paid-plan':
      'External collaborators need their own paid plan. Upgrade, or ask the organization to invite you as a member, which uses one of their seats.',
    'disclosure-outdated':
      'This invitation changed. Reopen your invitations to review it, then accept again.',
    'workspace-not-found': "The workspace for this invitation couldn't be found.",
    'server-error': "Couldn't process invitation. Try again.",
  }

/**
 * Maps an invitation error code (the thrown message from a failed accept/reject
 * request) to friendly copy, falling back to `fallback` for unknown codes such
 * as network errors.
 */
export function getInvitationErrorMessage(code: string, fallback: string): string {
  return INVITATION_ERROR_MESSAGES[code] ?? fallback
}

/** Distinct failure reasons listed in full before the remainder is counted instead. */
const MAX_LISTED_FAILURE_REASONS = 3

/**
 * Builds the submit error for a batch where some or all invitations failed.
 *
 * The server rejects per email and every reason names its own address, so the
 * reasons are listed rather than collapsed to the first one: inviting several
 * people who are all ineligible for the chosen membership is the common
 * multi-failure case, and reporting one of them hides who else needs attention.
 * Identical reasons are deduplicated, and beyond
 * {@link MAX_LISTED_FAILURE_REASONS} the tail is counted rather than listed so a
 * large batch cannot bury the modal in near-identical sentences.
 */
export function buildInviteFailureMessage(
  failures: BatchInvitationResult['failed'],
  attemptedCount: number
): string {
  if (failures.length === 1) return failures[0].error

  const headline =
    failures.length >= attemptedCount
      ? `None of the ${failures.length} invitations could be sent.`
      : `${failures.length} of ${attemptedCount} invitations could not be sent.`

  const reasons = [...new Set(failures.map((failure) => failure.error))]
  const listed = reasons.slice(0, MAX_LISTED_FAILURE_REASONS)
  const remaining = reasons.length - listed.length

  return [headline, ...listed, remaining > 0 ? `And ${remaining} more.` : null]
    .filter(Boolean)
    .join(' ')
}
