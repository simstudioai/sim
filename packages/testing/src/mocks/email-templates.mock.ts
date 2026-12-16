import { vi } from 'vitest'

const BRAND_NAME = 'Sim'

const LIMIT_SUBJECTS: Record<string, { warningSubject: string; reachedSubject: string }> = {
  credits: {
    warningSubject: "You're nearing your usage limit",
    reachedSubject: "You've reached your usage limit",
  },
  storage: {
    warningSubject: "You're running low on storage",
    reachedSubject: "You've reached your storage limit",
  },
  tables: {
    warningSubject: "You're running low on table space",
    reachedSubject: "You've reached your table limit",
  },
  seats: {
    warningSubject: "You're running low on seats",
    reachedSubject: "You've used all your seats",
  },
}

const EMAIL_SUBJECTS: Record<string, string> = {
  'sign-in': `Sign in to ${BRAND_NAME}`,
  'email-verification': `Verify your email for ${BRAND_NAME}`,
  'change-email': `Verify your new email for ${BRAND_NAME}`,
  'forget-password': `Reset your ${BRAND_NAME} password`,
  'reset-password': `Reset your ${BRAND_NAME} password`,
  'existing-account': `Sign-up attempt with your ${BRAND_NAME} email`,
  invitation: `You've been invited to join a team on ${BRAND_NAME}`,
  'subscription-offer': `Your plan on ${BRAND_NAME} is ready to claim`,
  'batch-invitation': `You've been invited to join a team and workspaces on ${BRAND_NAME}`,
  'workspace-added': `You've been added to a workspace on ${BRAND_NAME}`,
  'permission-access-request-created': `An access request needs review on ${BRAND_NAME}`,
  'permission-access-request-decided': `Your access request was updated on ${BRAND_NAME}`,
  'enterprise-subscription': `Your Enterprise Plan is now active on ${BRAND_NAME}`,
  'usage-threshold': `You're nearing your monthly budget on ${BRAND_NAME}`,
  'free-tier-upgrade': `You're at 80% of your free credits on ${BRAND_NAME}`,
  'payment-failed': `Payment failed on ${BRAND_NAME} — action required`,
  'credit-purchase': `Credits added to your ${BRAND_NAME} account`,
  'abandoned-checkout': 'Quick question',
  'free-tier-exhausted': `You've run out of free credits on ${BRAND_NAME}`,
  'schedule-disabled': `A schedule was turned off on ${BRAND_NAME}`,
  'deprecated-model': `A workflow uses a retired model on ${BRAND_NAME}`,
  'subprocessor-change': `Upcoming change to ${BRAND_NAME} sub-processors`,
  'onboarding-followup': `Quick question about ${BRAND_NAME}`,
  welcome: `Welcome to ${BRAND_NAME}`,
}

/**
 * Controllable mock functions for `@/components/emails`.
 *
 * - Every `render*Email` is a bare `vi.fn()` (returns `undefined`); set the rendered HTML per test.
 * - Every email/layout component is `vi.fn(() => null)`.
 * - The subject helpers port the real logic with the brand name `Sim`:
 *   `mockGetEmailSubject`, `mockGetLimitEmailSubject`, `mockGetPlanWelcomeSubject`,
 *   `mockGetRequestConfirmationSubject`, `mockGetOtpSubject`,
 *   `mockGetCredentialGroupInvitationSubject`.
 *
 * @example
 * ```ts
 * import { emailTemplatesMockFns } from '@sim/testing/mocks/email-templates.mock'
 *
 * emailTemplatesMockFns.mockRenderOTPEmail.mockResolvedValue('<html>123456</html>')
 * ```
 */
export const emailTemplatesMockFns = {
  mockExistingAccountEmail: vi.fn((_props?: unknown): null => null),
  mockOnboardingFollowupEmail: vi.fn((_props?: unknown): null => null),
  mockOTPVerificationEmail: vi.fn((_props?: unknown): null => null),
  mockResetPasswordEmail: vi.fn((_props?: unknown): null => null),
  mockTwoFactorChangedEmail: vi.fn((_props?: unknown): null => null),
  mockWelcomeEmail: vi.fn((_props?: unknown): null => null),
  mockAbandonedCheckoutEmail: vi.fn((_props?: unknown): null => null),
  mockCreditPurchaseEmail: vi.fn((_props?: unknown): null => null),
  mockCreditsExhaustedEmail: vi.fn((_props?: unknown): null => null),
  mockEnterpriseSubscriptionEmail: vi.fn((_props?: unknown): null => null),
  mockFreeTierUpgradeEmail: vi.fn((_props?: unknown): null => null),
  mockLimitThresholdEmail: vi.fn((_props?: unknown): null => null),
  mockPaymentFailedEmail: vi.fn((_props?: unknown): null => null),
  mockPlanWelcomeEmail: vi.fn((_props?: unknown): null => null),
  mockPlanEndedEmail: vi.fn((_props?: unknown): null => null),
  mockTrialNotStartedEmail: vi.fn((_props?: unknown): null => null),
  mockTrialEndingEmail: vi.fn((_props?: unknown): null => null),
  mockUsageLimitReachedEmail: vi.fn((_props?: unknown): null => null),
  mockUsageThresholdEmail: vi.fn((_props?: unknown): null => null),
  mockEmailButton: vi.fn((_props?: unknown): null => null),
  mockEmailFooter: vi.fn((_props?: unknown): null => null),
  mockEmailLayout: vi.fn((_props?: unknown): null => null),
  mockEmailStrong: vi.fn((_props?: unknown): null => null),
  mockBatchInvitationEmail: vi.fn((_props?: unknown): null => null),
  mockSubscriptionOfferEmail: vi.fn((_props?: unknown): null => null),
  mockInvitationEmail: vi.fn((_props?: unknown): null => null),
  mockWorkspaceAddedEmail: vi.fn((_props?: unknown): null => null),
  mockWorkspaceInvitationEmail: vi.fn((_props?: unknown): null => null),
  mockPermissionAccessRequestEmail: vi.fn((_props?: unknown): null => null),
  mockScheduleDisabledEmail: vi.fn((_props?: unknown): null => null),
  mockTriggerDisabledEmail: vi.fn((_props?: unknown): null => null),
  mockSubprocessorChangeEmail: vi.fn((_props?: unknown): null => null),
  mockDeprecatedModelEmail: vi.fn((_props?: unknown): null => null),
  mockHelpConfirmationEmail: vi.fn((_props?: unknown): null => null),
  mockRenderOTPEmail: vi.fn(),
  mockRenderExistingAccountEmail: vi.fn(),
  mockRenderPasswordResetEmail: vi.fn(),
  mockRenderTwoFactorChangedEmail: vi.fn(),
  mockRenderInvitationEmail: vi.fn(),
  mockRenderBatchInvitationEmail: vi.fn(),
  mockRenderSubscriptionOfferEmail: vi.fn(),
  mockRenderHelpConfirmationEmail: vi.fn(),
  mockRenderEnterpriseSubscriptionEmail: vi.fn(),
  mockRenderUsageThresholdEmail: vi.fn(),
  mockRenderUsageLimitReachedEmail: vi.fn(),
  mockRenderPermissionAccessRequestEmail: vi.fn(),
  mockRenderScheduleDisabledEmail: vi.fn(),
  mockRenderTriggerDisabledEmail: vi.fn(),
  mockRenderSubprocessorChangeEmail: vi.fn(),
  mockRenderDeprecatedModelEmail: vi.fn(),
  mockRenderFreeTierUpgradeEmail: vi.fn(),
  mockRenderLimitThresholdEmail: vi.fn(),
  mockRenderPlanWelcomeEmail: vi.fn(),
  mockRenderPlanEndedEmail: vi.fn(),
  mockRenderTrialNotStartedEmail: vi.fn(),
  mockRenderTrialEndingEmail: vi.fn(),
  mockRenderWelcomeEmail: vi.fn(),
  mockRenderOnboardingFollowupEmail: vi.fn(),
  mockRenderAbandonedCheckoutEmail: vi.fn(),
  mockRenderCreditsExhaustedEmail: vi.fn(),
  mockRenderCreditPurchaseEmail: vi.fn(),
  mockRenderWorkspaceInvitationEmail: vi.fn(),
  mockRenderWorkspaceAddedEmail: vi.fn(),
  mockRenderPaymentFailedEmail: vi.fn(),
  mockRenderInboxResponseEmail: vi.fn(),
  mockRenderInboxErrorEmail: vi.fn(),
  mockGetEmailSubject: vi.fn((type: string): string => EMAIL_SUBJECTS[type] ?? BRAND_NAME),
  mockGetLimitEmailSubject: vi.fn((reason: string, kind: 'warning' | 'reached'): string => {
    const copy = LIMIT_SUBJECTS[reason]
    const subject = kind === 'reached' ? copy.reachedSubject : copy.warningSubject
    return `${subject} on ${BRAND_NAME}`
  }),
  mockGetPlanWelcomeSubject: vi.fn(
    (planDisplayName: string): string =>
      `Your ${planDisplayName} plan is now active on ${BRAND_NAME}`
  ),
  mockGetTrialEndingSubject: vi.fn(
    (planDisplayName: string, endsOn: string): string =>
      `Your ${planDisplayName} free trial ends ${endsOn}`
  ),
  mockGetPlanEndedSubject: vi.fn(
    (planDisplayName: string): string => `Your ${planDisplayName} plan has ended on ${BRAND_NAME}`
  ),
  mockGetTrialNotStartedSubject: vi.fn(
    (planDisplayName: string): string => `Your ${planDisplayName} free trial didn't start`
  ),
  mockGetRequestConfirmationSubject: vi.fn((userSubject: string, requestType?: string): string =>
    requestType
      ? `Your ${requestType} request has been received: ${userSubject}`
      : `We've received your message: ${userSubject}`
  ),
  mockGetOtpSubject: vi.fn(
    (resourceLabel: string): string => `Verification code for ${resourceLabel}`
  ),
  mockGetCredentialGroupInvitationSubject: vi.fn(
    (inviterName: string | undefined, workspaceName: string): string =>
      inviterName
        ? `${inviterName} invited you to connect accounts for ${workspaceName} on ${BRAND_NAME}`
        : `You have been invited to connect accounts for ${workspaceName} on ${BRAND_NAME}`
  ),
}

/**
 * Static mock module for `@/components/emails`. Omits the style tokens, which only the
 * templates themselves read.
 *
 * @example
 * ```ts
 * vi.mock('@/components/emails', () => emailTemplatesMock)
 * ```
 */
export const emailTemplatesMock = {
  ExistingAccountEmail: emailTemplatesMockFns.mockExistingAccountEmail,
  OnboardingFollowupEmail: emailTemplatesMockFns.mockOnboardingFollowupEmail,
  OTPVerificationEmail: emailTemplatesMockFns.mockOTPVerificationEmail,
  ResetPasswordEmail: emailTemplatesMockFns.mockResetPasswordEmail,
  TwoFactorChangedEmail: emailTemplatesMockFns.mockTwoFactorChangedEmail,
  WelcomeEmail: emailTemplatesMockFns.mockWelcomeEmail,
  AbandonedCheckoutEmail: emailTemplatesMockFns.mockAbandonedCheckoutEmail,
  CreditPurchaseEmail: emailTemplatesMockFns.mockCreditPurchaseEmail,
  CreditsExhaustedEmail: emailTemplatesMockFns.mockCreditsExhaustedEmail,
  EnterpriseSubscriptionEmail: emailTemplatesMockFns.mockEnterpriseSubscriptionEmail,
  FreeTierUpgradeEmail: emailTemplatesMockFns.mockFreeTierUpgradeEmail,
  LimitThresholdEmail: emailTemplatesMockFns.mockLimitThresholdEmail,
  PaymentFailedEmail: emailTemplatesMockFns.mockPaymentFailedEmail,
  PlanWelcomeEmail: emailTemplatesMockFns.mockPlanWelcomeEmail,
  PlanEndedEmail: emailTemplatesMockFns.mockPlanEndedEmail,
  TrialNotStartedEmail: emailTemplatesMockFns.mockTrialNotStartedEmail,
  TrialEndingEmail: emailTemplatesMockFns.mockTrialEndingEmail,
  UsageLimitReachedEmail: emailTemplatesMockFns.mockUsageLimitReachedEmail,
  UsageThresholdEmail: emailTemplatesMockFns.mockUsageThresholdEmail,
  EmailButton: emailTemplatesMockFns.mockEmailButton,
  EmailFooter: emailTemplatesMockFns.mockEmailFooter,
  EmailLayout: emailTemplatesMockFns.mockEmailLayout,
  EmailStrong: emailTemplatesMockFns.mockEmailStrong,
  BatchInvitationEmail: emailTemplatesMockFns.mockBatchInvitationEmail,
  SubscriptionOfferEmail: emailTemplatesMockFns.mockSubscriptionOfferEmail,
  InvitationEmail: emailTemplatesMockFns.mockInvitationEmail,
  WorkspaceAddedEmail: emailTemplatesMockFns.mockWorkspaceAddedEmail,
  WorkspaceInvitationEmail: emailTemplatesMockFns.mockWorkspaceInvitationEmail,
  PermissionAccessRequestEmail: emailTemplatesMockFns.mockPermissionAccessRequestEmail,
  ScheduleDisabledEmail: emailTemplatesMockFns.mockScheduleDisabledEmail,
  TriggerDisabledEmail: emailTemplatesMockFns.mockTriggerDisabledEmail,
  SubprocessorChangeEmail: emailTemplatesMockFns.mockSubprocessorChangeEmail,
  DeprecatedModelEmail: emailTemplatesMockFns.mockDeprecatedModelEmail,
  HelpConfirmationEmail: emailTemplatesMockFns.mockHelpConfirmationEmail,
  renderOTPEmail: emailTemplatesMockFns.mockRenderOTPEmail,
  renderExistingAccountEmail: emailTemplatesMockFns.mockRenderExistingAccountEmail,
  renderPasswordResetEmail: emailTemplatesMockFns.mockRenderPasswordResetEmail,
  renderTwoFactorChangedEmail: emailTemplatesMockFns.mockRenderTwoFactorChangedEmail,
  renderInvitationEmail: emailTemplatesMockFns.mockRenderInvitationEmail,
  renderBatchInvitationEmail: emailTemplatesMockFns.mockRenderBatchInvitationEmail,
  renderSubscriptionOfferEmail: emailTemplatesMockFns.mockRenderSubscriptionOfferEmail,
  renderHelpConfirmationEmail: emailTemplatesMockFns.mockRenderHelpConfirmationEmail,
  renderEnterpriseSubscriptionEmail: emailTemplatesMockFns.mockRenderEnterpriseSubscriptionEmail,
  renderUsageThresholdEmail: emailTemplatesMockFns.mockRenderUsageThresholdEmail,
  renderUsageLimitReachedEmail: emailTemplatesMockFns.mockRenderUsageLimitReachedEmail,
  renderPermissionAccessRequestEmail: emailTemplatesMockFns.mockRenderPermissionAccessRequestEmail,
  renderScheduleDisabledEmail: emailTemplatesMockFns.mockRenderScheduleDisabledEmail,
  renderTriggerDisabledEmail: emailTemplatesMockFns.mockRenderTriggerDisabledEmail,
  renderSubprocessorChangeEmail: emailTemplatesMockFns.mockRenderSubprocessorChangeEmail,
  renderDeprecatedModelEmail: emailTemplatesMockFns.mockRenderDeprecatedModelEmail,
  renderFreeTierUpgradeEmail: emailTemplatesMockFns.mockRenderFreeTierUpgradeEmail,
  renderLimitThresholdEmail: emailTemplatesMockFns.mockRenderLimitThresholdEmail,
  renderPlanWelcomeEmail: emailTemplatesMockFns.mockRenderPlanWelcomeEmail,
  renderPlanEndedEmail: emailTemplatesMockFns.mockRenderPlanEndedEmail,
  renderTrialNotStartedEmail: emailTemplatesMockFns.mockRenderTrialNotStartedEmail,
  renderTrialEndingEmail: emailTemplatesMockFns.mockRenderTrialEndingEmail,
  renderWelcomeEmail: emailTemplatesMockFns.mockRenderWelcomeEmail,
  renderOnboardingFollowupEmail: emailTemplatesMockFns.mockRenderOnboardingFollowupEmail,
  renderAbandonedCheckoutEmail: emailTemplatesMockFns.mockRenderAbandonedCheckoutEmail,
  renderCreditsExhaustedEmail: emailTemplatesMockFns.mockRenderCreditsExhaustedEmail,
  renderCreditPurchaseEmail: emailTemplatesMockFns.mockRenderCreditPurchaseEmail,
  renderWorkspaceInvitationEmail: emailTemplatesMockFns.mockRenderWorkspaceInvitationEmail,
  renderWorkspaceAddedEmail: emailTemplatesMockFns.mockRenderWorkspaceAddedEmail,
  renderPaymentFailedEmail: emailTemplatesMockFns.mockRenderPaymentFailedEmail,
  renderInboxResponseEmail: emailTemplatesMockFns.mockRenderInboxResponseEmail,
  renderInboxErrorEmail: emailTemplatesMockFns.mockRenderInboxErrorEmail,
  getEmailSubject: emailTemplatesMockFns.mockGetEmailSubject,
  getLimitEmailSubject: emailTemplatesMockFns.mockGetLimitEmailSubject,
  getPlanWelcomeSubject: emailTemplatesMockFns.mockGetPlanWelcomeSubject,
  getTrialEndingSubject: emailTemplatesMockFns.mockGetTrialEndingSubject,
  getPlanEndedSubject: emailTemplatesMockFns.mockGetPlanEndedSubject,
  getTrialNotStartedSubject: emailTemplatesMockFns.mockGetTrialNotStartedSubject,
  getRequestConfirmationSubject: emailTemplatesMockFns.mockGetRequestConfirmationSubject,
  getOtpSubject: emailTemplatesMockFns.mockGetOtpSubject,
  getCredentialGroupInvitationSubject:
    emailTemplatesMockFns.mockGetCredentialGroupInvitationSubject,
}
