import { render } from '@react-email/render'
import { InboxErrorEmail, InboxResponseEmail } from '@/components/emails/agent/inbox-response-email'
import {
  ExistingAccountEmail,
  OnboardingFollowupEmail,
  OTPVerificationEmail,
  ResetPasswordEmail,
  type TwoFactorChange,
  TwoFactorChangedEmail,
  WelcomeEmail,
} from '@/components/emails/auth'
import {
  AbandonedCheckoutEmail,
  CreditPurchaseEmail,
  CreditsExhaustedEmail,
  EnterpriseSubscriptionEmail,
  FreeTierUpgradeEmail,
  LimitThresholdEmail,
  PaymentFailedEmail,
  PlanEndedEmail,
  PlanWelcomeEmail,
  TrialEndingEmail,
  TrialNotStartedEmail,
  UsageLimitReachedEmail,
  UsageThresholdEmail,
} from '@/components/emails/billing'
import {
  BatchInvitationEmail,
  InvitationEmail,
  SubscriptionOfferEmail,
  WorkspaceAddedEmail,
  WorkspaceInvitationEmail,
} from '@/components/emails/invitations'
import {
  ConnectionNeedsReconnectEmail,
  DataDrainFailingEmail,
  DeprecatedModelEmail,
  GleanImportNoticeEmail,
  type InactiveWorkspaceEmailRow,
  InactiveWorkspacesEmail,
  MeetingSharedEmail,
  OrganizationWebhookDisabledEmail,
  PermissionAccessRequestEmail,
  type PermissionAccessRequestEmailKind,
  type RetiredWorkspaceEmailRow,
  RetiredWorkspacesEmail,
  ScheduleDisabledEmail,
  type SubprocessorChange,
  SubprocessorChangeEmail,
  TriggerDisabledEmail,
  type UnusedDocumentEmailRow,
  UnusedDocumentsEmail,
} from '@/components/emails/notifications'
import { HelpConfirmationEmail } from '@/components/emails/support'
import type { TrialRefusal } from '@/lib/billing/trial'
import type { UpgradeReason } from '@/lib/billing/upgrade-reasons'
import { getBaseUrl } from '@/lib/core/utils/urls'
import type { WebhookDisableReason } from '@/lib/webhooks/polling/disable-reasons'
import type { ScheduleDisableReason } from '@/lib/workflows/schedules/disable-reasons'

interface WorkspaceInvitation {
  workspaceId: string
  workspaceName: string
  permission: 'admin' | 'write' | 'read'
}

export async function renderOTPEmail(
  otp: string,
  type:
    'sign-in' | 'email-verification' | 'change-email' | 'forget-password' = 'email-verification',
  chatTitle?: string
): Promise<string> {
  return await render(OTPVerificationEmail({ otp, type, chatTitle }))
}

export async function renderExistingAccountEmail(username: string): Promise<string> {
  return await render(ExistingAccountEmail({ username }))
}

export async function renderTwoFactorChangedEmail(
  username: string,
  change: TwoFactorChange
): Promise<string> {
  return await render(TwoFactorChangedEmail({ username, change }))
}

export async function renderPasswordResetEmail(
  username: string,
  resetLink: string
): Promise<string> {
  return await render(ResetPasswordEmail({ username, resetLink }))
}

export async function renderInvitationEmail(
  inviterName: string,
  organizationName: string,
  invitationUrl: string,
  expiresAt: Date
): Promise<string> {
  return await render(
    InvitationEmail({
      inviterName,
      organizationName,
      inviteLink: invitationUrl,
      expiresAt,
    })
  )
}

export async function renderBatchInvitationEmail(
  inviterName: string,
  organizationName: string,
  organizationRole: 'admin' | 'member',
  workspaceInvitations: WorkspaceInvitation[],
  acceptUrl: string,
  expiresAt: Date
): Promise<string> {
  return await render(
    BatchInvitationEmail({
      inviterName,
      organizationName,
      organizationRole,
      workspaceInvitations,
      acceptUrl,
      expiresAt,
    })
  )
}

export async function renderSubscriptionOfferEmail(
  params: Parameters<typeof SubscriptionOfferEmail>[0]
): Promise<string> {
  return await render(SubscriptionOfferEmail(params))
}

export async function renderHelpConfirmationEmail(
  type: 'bug' | 'feedback' | 'feature_request' | 'other',
  attachmentCount = 0
): Promise<string> {
  return await render(
    HelpConfirmationEmail({
      type,
      attachmentCount,
    })
  )
}

export async function renderEnterpriseSubscriptionEmail(userName: string): Promise<string> {
  const baseUrl = getBaseUrl()
  const loginLink = `${baseUrl}/login`

  return await render(
    EnterpriseSubscriptionEmail({
      userName,
      loginLink,
    })
  )
}

export async function renderUsageThresholdEmail(params: {
  userName?: string
  planName: string
  percentUsed: number
  currentUsage: number
  limit: number
  ctaLink: string
  trialEndsOn?: string
}): Promise<string> {
  return await render(UsageThresholdEmail(params))
}

export async function renderUsageLimitReachedEmail(params: {
  userName?: string
  planName: string
  scope: 'user' | 'organization'
  currentUsage: number
  limit: number
  ctaLink: string
  trialEndsOn?: string
}): Promise<string> {
  return await render(UsageLimitReachedEmail(params))
}

export async function renderPermissionAccessRequestEmail(params: {
  kind: PermissionAccessRequestEmailKind
  requestLink: string
}): Promise<string> {
  return await render(PermissionAccessRequestEmail(params))
}

export async function renderMeetingSharedEmail(params: {
  ownerName: string
  meetingTitle: string
  meetingLink: string
}): Promise<string> {
  return await render(MeetingSharedEmail(params))
}

export async function renderGleanImportNoticeEmail(params: {
  kind: 'reminder' | 'registration_rejected'
  organizationName: string
  link: string
}): Promise<string> {
  return await render(GleanImportNoticeEmail(params))
}

export async function renderScheduleDisabledEmail(params: {
  recipientName?: string
  resourceName?: string
  reason: ScheduleDisableReason
  failedCount?: number
  manageLink?: string
}): Promise<string> {
  return await render(ScheduleDisabledEmail(params))
}

/** Renders the email telling organization admins that Sim turned off a failing webhook endpoint. */
export async function renderOrganizationWebhookDisabledEmail(params: {
  organizationName: string
  endpointLabel: string
}): Promise<string> {
  return await render(OrganizationWebhookDisabledEmail(params))
}

/** Renders the email telling organization admins that a data drain keeps failing. */
export async function renderDataDrainFailingEmail(params: {
  organizationName: string
  drainName: string
  drainLink: string
}): Promise<string> {
  return await render(DataDrainFailingEmail(params))
}

/** Renders the monthly report of an organization's workspaces nobody has used in 90 days. */
export async function renderInactiveWorkspacesEmail(params: {
  organizationName: string
  total: number
  workspaces: InactiveWorkspaceEmailRow[]
  reviewLink: string
}): Promise<string> {
  return await render(InactiveWorkspacesEmail(params))
}

/** Renders the weekly digest of uploaded documents awaiting a keep-or-remove answer. */
export async function renderUnusedDocumentsEmail(params: {
  workspaceName: string
  unusedDays: number
  total: number
  documents: UnusedDocumentEmailRow[]
  reviewLink: string
}): Promise<string> {
  return await render(UnusedDocumentsEmail(params))
}

/** Renders the notice that departed members' workspaces were retired. */
export async function renderRetiredWorkspacesEmail(params: {
  organizationName: string
  workspaces: RetiredWorkspaceEmailRow[]
  reviewLink: string
}): Promise<string> {
  return await render(RetiredWorkspacesEmail(params))
}

/** Renders the email telling an owner that a connected account stopped working. */
export async function renderConnectionNeedsReconnectEmail(params: {
  recipientName?: string
  providerName: string
  connectionName?: string
  reconnectLink: string
}): Promise<string> {
  return await render(ConnectionNeedsReconnectEmail(params))
}

export async function renderTriggerDisabledEmail(params: {
  recipientName?: string
  workflowName?: string
  reason: WebhookDisableReason
  failedCount?: number
  manageLink?: string
}): Promise<string> {
  return await render(TriggerDisabledEmail(params))
}

export async function renderDeprecatedModelEmail(params: {
  recipientName?: string
  workflowName: string
  model: string
  successor?: string
  workflowLink?: string
}): Promise<string> {
  return await render(DeprecatedModelEmail(params))
}

export async function renderSubprocessorChangeEmail(params: {
  recipientName?: string
  changes: SubprocessorChange[]
  effectiveDate: Date
  objectionDeadline: Date
  objectionEmail: string
  subprocessorListUrl: string
  subscriptionUrl?: string
}): Promise<string> {
  return await render(SubprocessorChangeEmail(params))
}

export async function renderFreeTierUpgradeEmail(params: {
  userName?: string
  percentUsed: number
  currentUsage: number
  limit: number
  upgradeLink: string
}): Promise<string> {
  return await render(
    FreeTierUpgradeEmail({
      userName: params.userName,
      percentUsed: params.percentUsed,
      currentUsage: params.currentUsage,
      limit: params.limit,
      upgradeLink: params.upgradeLink,
    })
  )
}

export async function renderLimitThresholdEmail(params: {
  kind: 'warning' | 'reached'
  reason: UpgradeReason
  userName?: string
  usageLabel: string
  limitLabel: string
  percentUsed: number
  upgradeLink: string
}): Promise<string> {
  return await render(LimitThresholdEmail(params))
}

export async function renderPlanWelcomeEmail(params: {
  planName: string
  userName?: string
  loginLink?: string
  trial?: { endsOn: string; credits: string }
  trialRefusal?: TrialRefusal
}): Promise<string> {
  return await render(PlanWelcomeEmail(params))
}

export async function renderTrialEndingEmail(params: {
  planName: string
  userName?: string
  endsOn: string
  price: string
  billingLink: string
}): Promise<string> {
  return await render(TrialEndingEmail(params))
}

export async function renderPlanEndedEmail(params: {
  planName: string
  userName?: string
  upgradeLink: string
}): Promise<string> {
  return await render(PlanEndedEmail(params))
}

export async function renderTrialNotStartedEmail(params: {
  planName: string
  userName?: string
  upgradeLink: string
}): Promise<string> {
  return await render(TrialNotStartedEmail(params))
}

export async function renderWelcomeEmail(userName?: string): Promise<string> {
  return await render(WelcomeEmail({ userName }))
}

export async function renderOnboardingFollowupEmail(userName?: string): Promise<string> {
  return await render(OnboardingFollowupEmail({ userName }))
}

export async function renderAbandonedCheckoutEmail(userName?: string): Promise<string> {
  return await render(AbandonedCheckoutEmail({ userName }))
}

export async function renderCreditsExhaustedEmail(params: {
  userName?: string
  limit: number
  upgradeLink: string
}): Promise<string> {
  return await render(CreditsExhaustedEmail(params))
}

export async function renderCreditPurchaseEmail(params: {
  userName?: string
  amount: number
  newBalance: number
}): Promise<string> {
  return await render(
    CreditPurchaseEmail({
      userName: params.userName,
      amount: params.amount,
      newBalance: params.newBalance,
    })
  )
}

export async function renderWorkspaceInvitationEmail(
  inviterName: string,
  workspaceNames: string[],
  invitationLink: string,
  expiresAt: Date
): Promise<string> {
  return await render(
    WorkspaceInvitationEmail({
      inviterName,
      workspaceNames,
      invitationLink,
      expiresAt,
    })
  )
}

export async function renderWorkspaceAddedEmail(
  inviterName: string,
  workspaceName: string,
  workspaceLink: string
): Promise<string> {
  return await render(
    WorkspaceAddedEmail({
      inviterName,
      workspaceName,
      workspaceLink,
    })
  )
}

export async function renderPaymentFailedEmail(params: {
  userName?: string
  amountDue: number
  lastFourDigits?: string
  billingPortalUrl: string
  failureReason?: string
}): Promise<string> {
  return await render(
    PaymentFailedEmail({
      userName: params.userName,
      amountDue: params.amountDue,
      lastFourDigits: params.lastFourDigits,
      billingPortalUrl: params.billingPortalUrl,
      failureReason: params.failureReason,
    })
  )
}

/** Neutralize `javascript:`/`data:` hrefs that agent-authored markdown could emit. */
function stripUnsafeUrls(html: string): string {
  return html.replace(/href\s*=\s*(['"])(?:javascript|vbscript|data):.*?\1/gi, 'href="#"')
}

/** The agent's reply to an inbound email. */
export async function renderInboxResponseEmail(params: {
  markdown: string
  chatUrl: string
}): Promise<string> {
  return stripUnsafeUrls(await render(InboxResponseEmail(params)))
}

/** The agent's reply when the task could not be completed. */
export async function renderInboxErrorEmail(params: {
  error: string
  chatUrl: string
}): Promise<string> {
  return stripUnsafeUrls(await render(InboxErrorEmail(params)))
}
