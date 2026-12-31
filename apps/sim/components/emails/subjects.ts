import { UPGRADE_REASON_COPY, type UpgradeReason } from '@/lib/billing/upgrade-reasons'

/** Email subject type for all supported email templates */
export type EmailSubjectType =
  | 'sign-in'
  | 'email-verification'
  | 'change-email'
  | 'forget-password'
  | 'reset-password'
  | 'existing-account'
  | 'two-factor-enabled'
  | 'two-factor-changed'
  | 'two-factor-disabled'
  | 'two-factor-reset'
  | 'invitation'
  | 'subscription-offer'
  | 'batch-invitation'
  | 'workspace-added'
  | 'meeting-shared'
  | 'glean-import-reminder'
  | 'glean-registration-rejected'
  | 'permission-access-request-created'
  | 'permission-access-request-decided'
  | 'permission-access-request-approved-with-change'
  | 'permission-access-request-filed-decided'
  | 'permission-access-request-invitation-decided'
  | 'enterprise-subscription'
  | 'usage-threshold'
  | 'trial-usage-threshold'
  | 'trial-credits-exhausted'
  | 'free-tier-upgrade'
  | 'payment-failed'
  | 'credit-purchase'
  | 'abandoned-checkout'
  | 'free-tier-exhausted'
  | 'schedule-disabled'
  | 'trigger-disabled'
  | 'organization-webhook-disabled'
  | 'data-drain-failing'
  | 'inactive-workspaces'
  | 'unused-documents'
  | 'retired-workspaces'
  | 'connection-needs-reconnect'
  | 'deprecated-model'
  | 'subprocessor-change'
  | 'onboarding-followup'
  | 'welcome'

/**
 * Returns the email subject line for a given email type.
 * @param type - The type of email being sent
 * @returns The subject line for the email
 */
export function getEmailSubject(type: EmailSubjectType): string {
  switch (type) {
    case 'sign-in':
      return `Sign in to Sim`
    case 'email-verification':
      return `Verify your email for Sim`
    case 'change-email':
      return `Verify your new email for Sim`
    case 'forget-password':
      return `Reset your Sim password`
    case 'reset-password':
      return `Reset your Sim password`
    case 'existing-account':
      return `Sign-up attempt with your Sim email`
    case 'two-factor-enabled':
      return `Two-factor authentication turned on for your Sim account`
    case 'two-factor-changed':
      return `Your Sim authenticator app was changed`
    case 'two-factor-disabled':
      return `Two-factor authentication turned off for your Sim account`
    case 'two-factor-reset':
      return `Two-factor authentication reset on your Sim account`
    case 'invitation':
      return `You've been invited to join a team on Sim`
    case 'subscription-offer':
      return `Your plan on Sim is ready to claim`
    case 'batch-invitation':
      return `You've been invited to join a team and workspaces on Sim`
    case 'workspace-added':
      return `You've been added to a workspace on Sim`
    case 'meeting-shared':
      return `A meeting was shared with you on Sim`
    case 'glean-import-reminder':
      return `Import your Glean content into Sim`
    case 'glean-registration-rejected':
      return `Importing from Glean is turned off`
    case 'permission-access-request-created':
      return `An access request needs review on Sim`
    case 'permission-access-request-decided':
      return `Your access request was updated on Sim`
    case 'permission-access-request-approved-with-change':
      return 'Your access request was approved with a change'
    case 'permission-access-request-filed-decided':
      return `An access request you filed was updated on Sim`
    case 'permission-access-request-invitation-decided':
      return `An organization admin reviewed your invitation on Sim`
    case 'enterprise-subscription':
      return `Your Enterprise Plan is now active on Sim`
    case 'usage-threshold':
      return `You're nearing your monthly budget on Sim`
    case 'trial-usage-threshold':
      return `You're at 80% of your trial credits on Sim`
    case 'trial-credits-exhausted':
      return `You've used your trial credits on Sim`
    case 'free-tier-upgrade':
      return `You're at 80% of your free credits on Sim`
    case 'payment-failed':
      return `Payment failed on Sim — action required`
    case 'credit-purchase':
      return `Credits added to your Sim account`
    case 'abandoned-checkout':
      return `Quick question`
    case 'free-tier-exhausted':
      return `You've run out of free credits on Sim`
    case 'schedule-disabled':
      return `A schedule was turned off on Sim`
    case 'trigger-disabled':
      return `A trigger was turned off on Sim`
    case 'organization-webhook-disabled':
      return `A webhook endpoint was turned off on Sim`
    case 'data-drain-failing':
      return `A data drain is failing on Sim`
    case 'inactive-workspaces':
      return `Workspaces nobody has used in 90 days on Sim`
    case 'unused-documents':
      return `Documents nobody has used on Sim`
    case 'retired-workspaces':
      return `Departed members' workspaces to review on Sim`
    case 'connection-needs-reconnect':
      return `A connected account stopped working on Sim`
    case 'deprecated-model':
      return `A workflow uses a retired model on Sim`
    case 'subprocessor-change':
      return `Upcoming change to Sim sub-processors`
    case 'onboarding-followup':
      return `Quick question about Sim`
    case 'welcome':
      return `Welcome to Sim`
    default:
      return 'Sim'
  }
}

/**
 * Subject line for a per-category usage-limit email. Reuses the shared
 * {@link UPGRADE_REASON_COPY} so the subject matches the email body and the
 * upgrade-page header the user lands on.
 */
export function getLimitEmailSubject(reason: UpgradeReason, kind: 'warning' | 'reached'): string {
  const copy = UPGRADE_REASON_COPY[reason]
  const subject = kind === 'reached' ? copy.reachedSubject : copy.warningSubject
  return `${subject} on Sim`
}

/** The plan's display name is resolved at send time; it carries tier qualifiers. */
export function getPlanWelcomeSubject(planDisplayName: string, isTrial = false): string {
  return isTrial
    ? `Your ${planDisplayName} free trial has started on Sim`
    : `Your ${planDisplayName} plan is now active on Sim`
}

/** Names the date so the reminder reads as a deadline in the inbox. */
export function getTrialEndingSubject(planDisplayName: string, endsOn: string): string {
  return `Your ${planDisplayName} free trial ends ${endsOn}`
}

export function getPlanEndedSubject(planDisplayName: string): string {
  return `Your ${planDisplayName} plan has ended on Sim`
}

export function getTrialNotStartedSubject(planDisplayName: string): string {
  return `Your ${planDisplayName} free trial didn't start`
}

/** Echoes the sender's own subject line so the reply threads correctly. */
export function getRequestConfirmationSubject(userSubject: string, requestType?: string): string {
  return requestType
    ? `Your ${requestType} request has been received: ${userSubject}`
    : `We've received your message: ${userSubject}`
}

/** Names the resource being unlocked rather than the brand — that is what the recipient opened. */
export function getOtpSubject(resourceLabel: string): string {
  return `Verification code for ${resourceLabel}`
}

/**
 * Names only the organization and the integration. The requesting workflow's name is chosen by
 * whoever built the workflow, so it never appears in a subject line, where it could pose as a
 * message from someone else; the body shows it, cleaned and shortened.
 */
export function getCredentialGroupConnectionRequestSubject(input: {
  organizationName: string
  providerName: string
  /** A repeat request for a connection the person was already asked for. */
  reminder?: boolean
}): string {
  const subject = `${input.organizationName} asked you to connect ${input.providerName}`
  return input.reminder ? `Reminder: ${subject}` : subject
}

/**
 * Names the workspace so an external recipient can identify the request, and the
 * inviter when there is one — a workflow-issued invitation has no person to name.
 */
export function getCredentialGroupInvitationSubject(
  inviterName: string | undefined,
  workspaceName: string
): string {
  return inviterName
    ? `${inviterName} invited you to connect accounts for ${workspaceName} on Sim`
    : `You have been invited to connect accounts for ${workspaceName} on Sim`
}
