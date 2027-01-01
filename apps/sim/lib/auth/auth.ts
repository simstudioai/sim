import { cache } from 'react'
import { oauthProvider } from '@better-auth/oauth-provider'
import { stripe } from '@better-auth/stripe'
import { db } from '@sim/db'
import * as schema from '@sim/db/schema'
import { getOAuthServiceCloudRestriction } from '@sim/deployment-config/env-capabilities'
import { createLogger, getRequestContext, setRequestAuth, setRequestSession } from '@sim/logger'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { betterAuth, type BetterAuthOptions, type User } from 'better-auth'
import {
  APIError,
  createAuthMiddleware,
  getOAuthState,
  getSessionFromCtx,
  isAPIError,
  setShouldSkipSessionRefresh,
} from 'better-auth/api'
import { deleteSessionCookie, setSessionCookie } from 'better-auth/cookies'
import { nextCookies } from 'better-auth/next-js'
import {
  admin,
  captcha,
  customSession,
  emailOTP,
  genericOAuth,
  oneTimeToken,
  organization,
  twoFactor,
} from 'better-auth/plugins'
import { and, count, eq, inArray, sql } from 'drizzle-orm'
import { headers } from 'next/headers'
import Stripe from 'stripe'
import {
  getEmailSubject,
  renderExistingAccountEmail,
  renderOTPEmail,
  renderWelcomeEmail,
} from '@/components/emails'
import { readAttributionProperties } from '@/lib/analytics/attribution'
import { resolveExternalSignUpMarker, SIGN_UP_MARKER_COOKIE } from '@/lib/analytics/sign-up-marker'
import { getAccessControlConfig, isEmailAdmittedByAccessControl } from '@/lib/auth/access-control'
import { enqueueAdminRemovedChatCleanup } from '@/lib/auth/admin-removal-chat-cleanup'
import { holdAdminRemovalStops, stopAdminRemovedRuns } from '@/lib/auth/admin-removal-stops'
import { createAnonymousSession, ensureAnonymousUserExists } from '@/lib/auth/anonymous'
import { stableExternalAccountId } from '@/lib/auth/connectors/account-id'
import { buildConnectorProviders } from '@/lib/auth/connectors/providers'
import {
  ACCESS_RESTRICTED_ERROR_CODE,
  ACCESS_RESTRICTED_MESSAGE,
  applyRegistrationGate,
  getRequestedSignInProviderId,
  isSignInProviderAllowed,
  TWO_FACTOR_ISSUER,
} from '@/lib/auth/constants'
import { getAuthDatabase } from '@/lib/auth/database-context'
import { refuseDisposableAccountEmail } from '@/lib/auth/disposable-email-gate'
import { rememberPasswordProof } from '@/lib/auth/first-verification'
import {
  type AuthenticationSecurityAuditSnapshot,
  captureAuthenticationSecurityAudit,
  recordAuthenticationAudit,
  recordAuthenticationSecurityAudit,
  recordIdentityLinkedAudit,
  recordOAuthGrantAudit,
  recordPasswordResetAudit,
  recordTwoFactorSignOutAudit,
} from '@/lib/auth/lifecycle-audit'
import { hashOAuthToken, revokeUserOAuthGrants } from '@/lib/auth/oauth-access-token'
import { oauthAttemptPurposePlugin } from '@/lib/auth/oauth-attempt-purpose'
import {
  consentRequestClientIds,
  consentRequestNamesClient,
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_ACCESS_TOKEN_TTL_SECONDS,
  OAUTH_CODE_TTL_SECONDS,
  OAUTH_PUBLIC_REGISTRATION_SCOPES,
  OAUTH_REFRESH_TOKEN_PREFIX,
  OAUTH_REFRESH_TOKEN_TTL_SECONDS,
  OAUTH_SCOPES,
  SIM_CLI_CLIENT_ID,
} from '@/lib/auth/oauth-provider'
import { bindOAuthIssuedResource, oauthResourcePlugin } from '@/lib/auth/oauth-resource'
import { sendPasswordResetEmail } from '@/lib/auth/password-reset-email'
import { getMemberOrganizationId } from '@/lib/auth/security-policy'
import { getSessionSubject, prepareSessionForCreation } from '@/lib/auth/session-hooks'
import { clampExpiryForSession } from '@/lib/auth/session-policy'
import { getActiveOrganizationId } from '@/lib/auth/session-response'
import { assertSignInNotLocked, clearFailedSignIns } from '@/lib/auth/sign-in-lockout'
import { createSimAuthAdapter } from '@/lib/auth/sim-auth-adapter'
import { refuseSsoCallbackLink } from '@/lib/auth/sso/account-access'
import { admitSsoUser, type SsoJitAdmissionResult } from '@/lib/auth/sso/application/admit-sso-user'
import {
  getSsoStartingApproval,
  recordSsoStartingApproval,
  resolveSsoCallbackProvider,
} from '@/lib/auth/sso/callback-context'
import { refuseSsoCallbackEmailOutsideProviderDomain } from '@/lib/auth/sso/callback-email-domain'
import { isSsoCallbackPath } from '@/lib/auth/sso/callback-provider'
import { SSO_TRUSTED_PROVIDERS } from '@/lib/auth/sso/constants'
import { configuredSsoPlugin } from '@/lib/auth/sso/plugin'
import { pendingSecondFactor, twoFactorGuardPlugin } from '@/lib/auth/two-factor/guard'
import {
  getTwoFactorState,
  isTwoFactorRequiredForOrganization,
  needsTwoFactorSetup,
} from '@/lib/auth/two-factor/policy'
import {
  assertPersonalCheckoutAllowed,
  assertSelfServeCheckoutRequest,
  authorizeSubscriptionReference,
  isPersonalCheckoutRequest,
} from '@/lib/billing/authorization'
import {
  type CheckoutAdmissionClaim,
  claimCheckoutAdmission,
  releaseCheckoutAdmission,
  resolveCheckoutReferenceId,
} from '@/lib/billing/checkout-admission'
import { SKIP_PRO_TRIAL_METADATA_KEY } from '@/lib/billing/constants'
import { invalidateReportingUsagePrefixes } from '@/lib/billing/core/reporting-usage-epoch'
import {
  getOrganizationIdForSubscriptionReference,
  syncSubscriptionPlan,
  writeBillingInterval,
} from '@/lib/billing/core/subscription'
import { handleNewSignInAccount, handleNewUser } from '@/lib/billing/core/usage'
import { ensureOrganizationForTeamSubscription } from '@/lib/billing/organization'
import { isEnterprise, isTeam } from '@/lib/billing/plan-helpers'
import {
  didSubscriptionPriceChange,
  getPlans,
  resolvePlanFromStripeSubscription,
} from '@/lib/billing/plans'
import {
  activateSubscription,
  logUnresolvedStripePlan,
  sendCheckoutEmailAfterRetry,
} from '@/lib/billing/subscriptions/activation'
import {
  enforceTrialCardEligibilityForCheckout,
  getProTrialCheckoutParams,
} from '@/lib/billing/trial'
import { syncSeatsFromStripeQuantity } from '@/lib/billing/validation/seat-management'
import { handleAbandonedCheckout } from '@/lib/billing/webhooks/checkout'
import { handleChargeDispute, handleDisputeClosed } from '@/lib/billing/webhooks/disputes'
import { handleEnterpriseAutoPaySetup } from '@/lib/billing/webhooks/enterprise-auto-pay'
import {
  handleInvoicePaymentFailed,
  handleInvoicePaymentSucceeded,
} from '@/lib/billing/webhooks/invoices'
import { handleTrialWillEnd } from '@/lib/billing/webhooks/plan-notices'
import { handleSubscriptionDeleted } from '@/lib/billing/webhooks/subscription'
import { handleStripeSubscriptionChange } from '@/lib/billing/webhooks/subscription-events'
import { recordCustomerRestoreAfterHook } from '@/lib/billing/webhooks/subscription-sync'
import { env } from '@/lib/core/config/env'
import {
  isAuthDisabled,
  isBillingEnabled,
  isEmailPasswordAuthEnabled,
  isEmailSignupAllowed,
  isEmailVerificationEnabled,
  isGithubAuthDisabled,
  isGoogleAuthDisabled,
  isHosted,
  isMicrosoftAuthDisabled,
  isOrganizationsEnabled,
  isSelfServeRegistrationClosed,
  isSignupMxValidationEnabled,
  isSsoEnabled,
} from '@/lib/core/config/env-flags'
import { validateCallbackUrl } from '@/lib/core/security/input-validation'
import { getTrustedOrigins } from '@/lib/core/security/trusted-origins'
import { PlatformEvents } from '@/lib/core/telemetry'
import { trustedProxies } from '@/lib/core/utils/request'
import { getBaseUrl, isLocalhostUrl } from '@/lib/core/utils/urls'
import { CredentialAccountConflictError } from '@/lib/credentials/draft-hooks'
import {
  captureOAuthCredentialDraftBinding,
  consumeOAuthCredentialDraftBinding,
  processCredentialDraft,
  refuseConflictingCredentialReconnect,
} from '@/lib/credentials/draft-processor'
import { microsoftSignInProviderOptions } from '@/lib/credentials/microsoft-endpoints'
import { sendEmail } from '@/lib/messaging/email/mailer'
import { getFromEmailAddress, getPersonalEmailFrom } from '@/lib/messaging/email/utils'
import { quickValidateEmail } from '@/lib/messaging/email/validation'
import { validateSignupEmailMx } from '@/lib/messaging/email/validation.server'
import { isEmailVerificationEffectivelyEnabled } from '@/lib/messaging/email/verification'
import { scheduleLifecycleEmail } from '@/lib/messaging/lifecycle'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { formatApolloAuthorizationUrl } from '@/lib/oauth/apollo'
import {
  resolveConnectDraftOutboundScope,
  withConnectDraftOutboundScope,
} from '@/lib/oauth/connect-scope.server'
import { clearRecordedRevocation } from '@/lib/oauth/credential-service'
import {
  getMicrosoftRefreshTokenExpiry,
  isMicrosoftProvider,
  mapMicrosoftProfileToUser,
} from '@/lib/oauth/microsoft'
import {
  assertMicrosoftDataverseOAuthLinkRequest,
  MICROSOFT_DATAVERSE_PROVIDER_ID,
} from '@/lib/oauth/microsoft-dataverse'
import { clearOAuthRefreshDeadFlag } from '@/lib/oauth/refresh-coordination'
import {
  extractSalesforceInstanceUrl,
  isSalesforceOAuthProviderId,
  withSalesforceInstanceScope,
} from '@/lib/oauth/salesforce'
import { fetchSalesforceInstanceUrl } from '@/lib/oauth/salesforce-instance.server'
import { extractSlackTeamId, fanOutSlackTokenChain } from '@/lib/oauth/slack'
import { getCanonicalScopesForProvider } from '@/lib/oauth/utils'
import { joinInstanceOrganization } from '@/lib/organizations/instance-org'
import { revokeAllUserSessions } from '@/lib/organizations/members/revocation'
import { capabilityRefusal } from '@/lib/permission-groups/capability-assertions'
import {
  isCapabilityWithheldForUser,
  isOAuthClientWithheldForUser,
} from '@/lib/permission-groups/user-scope.server'
import { captureServerEvent, getPostHogClient } from '@/lib/posthog/server'
import { disableUserResources } from '@/lib/workflows/lifecycle'

const logger = createLogger('Auth')

/** Providers whose token response omits `scope`; the account records the requested set instead. */
const SCOPELESS_TOKEN_RESPONSE_PROVIDERS: ReadonlySet<string> = new Set(['box', 'autodesk'])

/** Sign-in error codes for the refusals a person can act on; the rest read as a failed setup. */
const SSO_ADMISSION_ERROR_CODES: Partial<
  Record<Extract<SsoJitAdmissionResult, { kind: 'denied' }>['reason'], string>
> = {
  'seats-unavailable': 'sso_no_seats',
  'organization-conflict': 'sso_account_conflict',
  'owner-approval-required': 'sso_owner_approval_required',
}

function buildSsoAdmissionErrorUrl(code: string, callbackLocation?: string | null): string {
  const callbackUrl =
    callbackLocation && validateCallbackUrl(callbackLocation) ? callbackLocation : APP_ENTRY_PATH
  const params = new URLSearchParams({ error: code, callbackUrl })
  return `${getBaseUrl()}/sso?${params.toString()}`
}

const trustedOrigins = getTrustedOrigins((value) =>
  logger.warn('Ignoring invalid entry in TRUSTED_ORIGINS', { value })
)

/**
 * Extra provider IDs appended to `trustedProviders`, from `SSO_PROVIDER_ID` and
 * `SSO_TRUSTED_PROVIDER_IDS`. Empty when SSO is disabled.
 *
 * These no longer affect SSO sign-in: the plugin passes `trustProviderByName:
 * false`, disabling the name-based branch, so SSO trust comes only from
 * `domainVerified`. Kept because non-SSO providers still link by name.
 */
const additionalTrustedSsoProviders = isSsoEnabled
  ? [env.SSO_PROVIDER_ID, ...(env.SSO_TRUSTED_PROVIDER_IDS?.split(',') ?? [])]
      .map((id) => id?.trim())
      .filter((id): id is string => Boolean(id))
  : []

if (env.NODE_ENV === 'production') {
  const baseUrl = getBaseUrl()
  if (isLocalhostUrl(baseUrl)) {
    logger.warn(
      'NEXT_PUBLIC_APP_URL points to localhost in production. Self-hosted deployments must set NEXT_PUBLIC_APP_URL to the public URL users access (e.g. https://sim.example.com), otherwise auth POST requests from any non-localhost origin will be rejected by trustedOrigins. Set TRUSTED_ORIGINS to allow additional public origins.',
      { baseUrl }
    )
  }
}

/**
 * Resolves the Stripe billing plugin's client and webhook signing secret, or `null` when the plugin
 * must not register. Stripe's verifier accepts a signature computed with an empty key, so a missing
 * `STRIPE_WEBHOOK_SECRET` disables the plugin rather than exposing a forgeable webhook receiver.
 */
function resolveStripeBilling() {
  if (!isBillingEnabled || !env.STRIPE_SECRET_KEY) return null
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET
  if (!webhookSecret?.trim()) {
    logger.error(
      'BILLING_ENABLED and STRIPE_SECRET_KEY are set but STRIPE_WEBHOOK_SECRET is not; the Stripe billing plugin is disabled until it is configured'
    )
    return null
  }
  return {
    client: new Stripe(env.STRIPE_SECRET_KEY, { apiVersion: '2025-08-27.basil' }),
    webhookSecret,
  }
}

const stripeBilling = resolveStripeBilling()

/** The caller's request as an audit entry reads it; a direct library call may carry only headers. */
function auditRequestOf(ctx: { request?: Request; headers?: Headers }) {
  return ctx.request ?? (ctx.headers ? { headers: ctx.headers } : undefined)
}

/**
 * Records an approval on the consent page, once the authorization went through: an approval that
 * still needs a fresh sign-in is answered with another page to visit instead of a code.
 */
async function recordConsentAudit(
  ctx: Parameters<Parameters<typeof createAuthMiddleware>[0]>[0]
): Promise<void> {
  const returned = ctx.context.returned
  if (!isRecordLike(returned) || typeof returned.url !== 'string') return
  if (!URL.canParse(returned.url) || !new URL(returned.url).searchParams.has('code')) return
  if (typeof ctx.body?.oauth_query !== 'string') return
  const query = new URLSearchParams(ctx.body.oauth_query)
  const clientId = query.get('client_id')
  /** The app already has its code, so a failed read costs the entry and not the consent. */
  const session = await getSessionFromCtx(ctx).catch(() => null)
  if (!clientId || !session?.user) return
  const scope = typeof ctx.body.scope === 'string' ? ctx.body.scope : query.get('scope')
  await recordOAuthGrantAudit({
    event: 'authorized',
    userId: session.user.id,
    clientId,
    scopes: scope?.split(' ') ?? [],
    request: auditRequestOf(ctx),
  })
}

/**
 * Resolves a connecting Salesforce token's instance from the egress route of the workspace or
 * organization whose connect draft started the callback.
 */
async function fetchConnectingSalesforceInstanceUrl(params: {
  draftId: string | undefined
  userId: string
  providerId: string
  accessToken: string
}): Promise<string | undefined> {
  const inDraftScope = await resolveConnectDraftOutboundScope(params)
  return inDraftScope(() => fetchSalesforceInstanceUrl(params.providerId, params.accessToken))
}

/**
 * A fresh Slack connect re-issues the installation's rotating token chain,
 * invalidating the copies held by sibling account rows for the same team (Slack
 * bot tokens are per-installation, not per-grant). Propagates the new chain so
 * every sibling is valid again, and clears the installation's dead flag. A
 * failure is logged, never thrown: the connect itself already succeeded.
 */
async function propagateFreshSlackConnect(account: {
  userId: string
  providerId: string
  accountId: string
  accessToken?: string | null
  refreshToken?: string | null
  accessTokenExpiresAt?: Date | null
}): Promise<void> {
  if (account.providerId !== 'slack' || !account.accessToken) return
  try {
    const teamId = extractSlackTeamId(account.accountId)
    if (!teamId) return
    // Clear the dead flag before fanning out: the connect itself proves the
    // installation has live tokens, and a fan-out failure must not leave the
    // hour-long flag blocking refreshes.
    await clearOAuthRefreshDeadFlag(`slack:${teamId}`)
    await fanOutSlackTokenChain(teamId, {
      accessToken: account.accessToken,
      refreshToken: account.refreshToken ?? null,
      accessTokenExpiresAt: account.accessTokenExpiresAt ?? null,
    })
    logger.info('Propagated Slack installation token chain', { userId: account.userId, teamId })
  } catch (error) {
    logger.error('Failed to propagate Slack token chain', { userId: account.userId, error })
  }
}

const microsoftSignInOptions = microsoftSignInProviderOptions()

/** Auth contexts of the requests that registered a user, whose first identity is not a new link. */
const registeringContexts = new WeakSet<object>()

export const auth = betterAuth({
  baseURL: getBaseUrl(),
  // Where Better Auth sends OAuth callbacks that fail before the flow state is
  // parsed — most commonly a provider-side Cancel/Deny. Without this it
  // defaults to a nonexistent `/error` (a 404 dead-end), which strands the
  // desktop sign-in/connect handoffs since their loopback is never pinged.
  onAPIError: { errorURL: `${getBaseUrl()}/oauth-error` },
  trustedOrigins,
  database: (options: BetterAuthOptions) => createSimAuthAdapter(options),
  /**
   * The two-factor plugin's endpoints Sim does not use. Reading back the authenticator URI needs
   * only a session for users without a password, so a stolen session could copy the secret; the
   * emailed-code factor is not offered, because a code sent to the inbox that also resets the
   * password is not a second factor.
   */
  disabledPaths: ['/two-factor/get-totp-uri', '/two-factor/send-otp', '/two-factor/verify-otp'],
  session: {
    /**
     * Off, so every session read checks the session row. A cached session is a signed cookie that
     * Better Auth trusts without reading the database, which let a signed-out, revoked or reset
     * session keep authorizing requests until the cache expired.
     */
    cookieCache: { enabled: false },
    expiresIn: 30 * 24 * 60 * 60, // 30 days (how long a session can last overall)
    updateAge: 24 * 60 * 60, // 24 hours (how often to refresh the expiry)
    freshAge: 0,
  },
  advanced: {
    ipAddress: {
      ...(trustedProxies.length > 0 ? { trustedProxies } : {}),
    },
    /**
     * Better Auth keeps a started provider sign-in for 10 minutes but its cookie for 5, which
     * refuses anyone who spends longer than that at the provider.
     */
    cookies: { state: { attributes: { maxAge: 10 * 60 } } },
  },
  user: {
    /**
     * Account deletion runs through `POST /api/users/me/deletion`, which owns the
     * whole procedure — the blocker preflight, the storage purge, and the
     * constraint-ordered teardown that a bare `DELETE FROM "user"` cannot
     * express. Better Auth's endpoint stays off, and `beforeDelete` refuses
     * unconditionally so that flipping `enabled` can never route a deletion
     * around any of it.
     */
    deleteUser: {
      enabled: false,
      beforeDelete: async () => {
        throw new Error('Account deletion runs through POST /api/users/me/deletion')
      },
    },
  },
  databaseHooks: {
    user: {
      create: {
        before: async (user, context) => {
          const accessControl = await getAccessControlConfig()
          if (!isEmailAdmittedByAccessControl(user.email, accessControl)) {
            throw new APIError('FORBIDDEN', {
              code: ACCESS_RESTRICTED_ERROR_CODE,
              message: ACCESS_RESTRICTED_MESSAGE,
            })
          }
          if (isHosted) await refuseDisposableAccountEmail(user.email, context?.path)
          await refuseSsoCallbackEmailOutsideProviderDomain(user.email, context)
          if (context) registeringContexts.add(context.context)
          return { data: user }
        },
        after: async (user, context) => {
          logger.info('[databaseHooks.user.create.after] User created, initializing stats', {
            userId: user.id,
          })

          try {
            PlatformEvents.userSignedUp({
              userId: user.id,
              authMethod: 'email',
            })
          } catch {
            // Telemetry should not fail the operation
          }

          try {
            const client = getPostHogClient()
            if (client) {
              // Lazy so the ~90 KB domain list parses only when a sign-up is tracked.
              const { isFreeEmailDomain } = await import('@/lib/messaging/email/free-email')
              client.identify({
                distinctId: user.id,
                properties: {
                  ...(user.email
                    ? {
                        email: user.email,
                        email_type: isFreeEmailDomain(user.email) ? 'personal' : 'work',
                      }
                    : {}),
                  ...(user.name ? { name: user.name } : {}),
                },
              })
            }
          } catch {
            // Telemetry should not fail the operation
          }

          try {
            await handleNewUser(user.id, context)
          } catch (error) {
            logger.error('[databaseHooks.user.create.after] Failed to initialize user stats', {
              userId: user.id,
              error,
            })
          }

          /**
           * Places the user in the instance organization before they reach the
           * workspace list, so their first workspace is created org-owned and
           * org-scoped enterprise settings apply to it from the start. No-ops
           * unless `INSTANCE_ORG_NAME` is set, and swallows its own failures so
           * organization setup can never block a signup.
           */
          await joinInstanceOrganization(user.id)

          if (isHosted && user.email && user.emailVerified) {
            try {
              const html = await renderWelcomeEmail(user.name || undefined)
              const { from, replyTo } = getPersonalEmailFrom()

              await sendEmail({
                to: user.email,
                subject: getEmailSubject('welcome'),
                html,
                from,
                replyTo,
                emailType: 'transactional',
              })

              logger.info('[databaseHooks.user.create.after] Welcome email sent to OAuth user', {
                userId: user.id,
              })
            } catch (error) {
              logger.error('[databaseHooks.user.create.after] Failed to send welcome email', {
                userId: user.id,
                error,
              })
            }

            try {
              await scheduleLifecycleEmail({
                userId: user.id,
                type: 'onboarding-followup',
                delayDays: 5,
              })
            } catch (error) {
              logger.error(
                '[databaseHooks.user.create.after] Failed to schedule onboarding followup email',
                { userId: user.id, error }
              )
            }
          }
        },
      },
      update: {
        before: async (user, context) => {
          if (user.email) await refuseSsoCallbackEmailOutsideProviderDomain(user.email, context)
          return { data: user }
        },
        after: async (user) => {
          if (user.banned) {
            await disableUserResources(user.id)
          }
        },
      },
      /**
       * The admin plugin's `/admin/remove-user` deletes the user row through Better Auth, without
       * `deleteUserAccount`, so no shared-resource handoff runs; its usage rows stay, unlinked from
       * the user. Better Auth runs `after` once the delete commits, which is when the stored
       * per-member reporting prefixes that still count those rows under the user are discarded,
       * and when the runs the cascade orphaned are stopped: in-flight ones at once, queued ones by
       * the outbox worker, since this module cannot load that delivery. The cleanup of the chats
       * the cascade erases is queued, delayed, before the delete instead, and a failure to queue it
       * refuses the removal.
       */
      delete: {
        before: async (user) => {
          await holdAdminRemovalStops(user)
          await enqueueAdminRemovedChatCleanup(user)
        },
        after: async (user) => {
          await stopAdminRemovedRuns(user)
          await invalidateReportingUsagePrefixes()
        },
      },
    },
    account: {
      create: {
        before: async (account, context) => {
          await refuseSsoCallbackLink(account.userId, context)
          const modifiedAccount = { ...account }
          let reconnectDraftId: string | undefined

          if (context?.path.startsWith('/oauth2/callback/')) {
            let draftId: string | undefined
            try {
              draftId = await captureOAuthCredentialDraftBinding(context, () => getOAuthState())
            } catch (error) {
              logger.error('[account.create.before] Failed to read OAuth credential draft state', {
                userId: account.userId,
                providerId: account.providerId,
                error,
              })
              throw error
            }
            reconnectDraftId = draftId
          }

          if (account.accessToken && isSalesforceOAuthProviderId(account.providerId)) {
            const instanceUrl = await fetchConnectingSalesforceInstanceUrl({
              draftId: reconnectDraftId,
              userId: account.userId,
              providerId: account.providerId,
              accessToken: account.accessToken,
            })
            if (instanceUrl) {
              modifiedAccount.scope = withSalesforceInstanceScope(instanceUrl, account.scope)
            }
          }

          if (isMicrosoftProvider(account.providerId)) {
            modifiedAccount.refreshTokenExpiresAt = getMicrosoftRefreshTokenExpiry()
          }

          // Box and Autodesk token responses include no scope field, so Better Auth
          // stores nothing. Populate it from the requested scopes so the
          // credential-selector can verify permissions.
          if (SCOPELESS_TOKEN_RESPONSE_PROVIDERS.has(account.providerId) && !account.scope) {
            const requestedScopes = getCanonicalScopesForProvider(account.providerId)
            if (requestedScopes.length > 0) {
              modifiedAccount.scope = requestedScopes.join(' ')
            }
          }

          /**
           * The after-hook runs once the callback has already answered, so a
           * reconnect onto an account another credential in the workspace uses
           * has to be refused here, before the row exists, to send the user
           * back with a reason instead of a 500. The fresh grant still lands
           * on the identity's existing rows: the provider may already have
           * rotated their tokens away (Slack installations do).
           */
          if (context && reconnectDraftId) {
            const conflictRedirectUrl = await refuseConflictingCredentialReconnect({
              draftId: reconnectDraftId,
              account: modifiedAccount,
              oauthState: await getOAuthState(),
            })
            if (conflictRedirectUrl) {
              consumeOAuthCredentialDraftBinding(context)
              await propagateFreshSlackConnect(modifiedAccount)
              throw new APIError('FOUND', undefined, { location: conflictRedirectUrl })
            }
          }

          return { data: modifiedAccount }
        },
        after: async (account, context) => {
          if (context && !registeringContexts.has(context.context)) {
            await recordIdentityLinkedAudit({
              path: context.path,
              userId: account.userId,
              providerId: account.providerId,
              request: auditRequestOf(context),
            })
          }

          /**
           * Migrate credentials from stale account rows to the newly created one.
           *
           * Re-connecting the same external identity creates a new row (see
           * `stableExternalAccountId`). We detect the stale siblings here by
           * comparing the stable prefix, migrate any credential FKs to the new
           * row, then delete the stale rows.
           */
          try {
            const stablePrefix = stableExternalAccountId(account.accountId)

            if (stablePrefix) {
              const siblings = await db
                .select({ id: schema.account.id, accountId: schema.account.accountId })
                .from(schema.account)
                .where(
                  and(
                    eq(schema.account.userId, account.userId),
                    eq(schema.account.providerId, account.providerId),
                    sql`${schema.account.id} != ${account.id}`
                  )
                )

              const staleRows = siblings.filter(
                (row) => stableExternalAccountId(row.accountId) === stablePrefix
              )

              if (staleRows.length > 0) {
                const staleIds = staleRows.map((row) => row.id)

                await db
                  .update(schema.credential)
                  .set({ accountId: account.id })
                  .where(inArray(schema.credential.accountId, staleIds))

                await db.delete(schema.account).where(inArray(schema.account.id, staleIds))

                logger.info('[account.create.after] Migrated credentials from stale accounts', {
                  userId: account.userId,
                  providerId: account.providerId,
                  newAccountId: account.id,
                  migratedFrom: staleIds,
                })
              }
            }
          } catch (error) {
            logger.error('[account.create.after] Failed to clean up stale accounts', {
              userId: account.userId,
              providerId: account.providerId,
              error,
            })
          }

          await propagateFreshSlackConnect(account)

          const isOAuth2Callback = context?.path.startsWith('/oauth2/callback/') === true
          const credentialDraftBinding = context
            ? consumeOAuthCredentialDraftBinding(context)
            : undefined

          if (isOAuth2Callback && !credentialDraftBinding) {
            throw new Error(
              'OAuth credential draft binding was not captured before account creation'
            )
          }

          if (credentialDraftBinding) {
            try {
              await processCredentialDraft({
                draftId: credentialDraftBinding.draftId,
                userId: account.userId,
                providerId: account.providerId,
                accountId: account.id,
              })
            } catch (error) {
              if (error instanceof CredentialAccountConflictError) {
                logger.warn('[account.create.after] Refused a conflicting credential reconnect', {
                  userId: account.userId,
                  providerId: account.providerId,
                  credentialId: error.credentialId,
                  conflictingCredentialId: error.conflictingCredentialId,
                })
              } else {
                logger.error('[account.create.after] Failed to process credential draft', {
                  userId: account.userId,
                  providerId: account.providerId,
                  error,
                })
                if (credentialDraftBinding.draftId) throw error
              }
            }
          }

          try {
            const { ensureUserStatsExists } = await import('@/lib/billing/core/usage')
            await ensureUserStatsExists(account.userId, context)
          } catch (error) {
            logger.error('[databaseHooks.account.create.after] Failed to ensure user stats', {
              userId: account.userId,
              accountId: account.id,
              error,
            })
          }

          try {
            await handleNewSignInAccount(account, context)
          } catch (error) {
            logger.error('[databaseHooks.account.create.after] Deleted-identity check failed', {
              userId: account.userId,
              error,
            })
          }

          try {
            const [{ value: accountCount }] = await db
              .select({ value: count() })
              .from(schema.account)
              .where(eq(schema.account.userId, account.userId))

            if (accountCount === 1) {
              const { providerId } = account
              const authMethod =
                providerId === 'credential'
                  ? 'email'
                  : SSO_TRUSTED_PROVIDERS.includes(providerId)
                    ? 'sso'
                    : 'oauth'

              // Consent-gated cookies survive the IdP callback (OAuth GET, SAML cross-site
              // POST), so this reads the landing touch, not the provider's redirect.
              const attribution = readAttributionProperties((name) => context?.getCookie(name))

              captureServerEvent(
                account.userId,
                'user_created',
                {
                  auth_method: authMethod,
                  ...(providerId !== 'credential' ? { provider: providerId } : {}),
                  ...attribution,
                },
                { setOnce: { signup_at: new Date().toISOString(), ...attribution } }
              )

              const signUpMarker =
                context &&
                resolveExternalSignUpMarker({
                  marker: context.getCookie(SIGN_UP_MARKER_COOKIE),
                  providerId,
                  isSso: isSsoCallbackPath(context.path),
                })
              if (signUpMarker) {
                context.setCookie(SIGN_UP_MARKER_COOKIE, signUpMarker.method, {
                  path: '/',
                  maxAge: signUpMarker.maxAgeSeconds,
                  sameSite: 'lax',
                  secure: getBaseUrl().startsWith('https://'),
                })
              }
            }
          } catch (error) {
            logger.error(
              '[databaseHooks.account.create.after] Failed to capture user_created event',
              {
                userId: account.userId,
                error,
              }
            )
          }

          if (isSalesforceOAuthProviderId(account.providerId)) {
            const updates: {
              accessTokenExpiresAt?: Date
              scope?: string
            } = {}

            if (!account.accessTokenExpiresAt) {
              updates.accessTokenExpiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000)
            }

            // The before hook already stored the instance when its lookup succeeded.
            if (account.accessToken && !extractSalesforceInstanceUrl(account.scope)) {
              const instanceUrl = await fetchConnectingSalesforceInstanceUrl({
                draftId: credentialDraftBinding?.draftId,
                userId: account.userId,
                providerId: account.providerId,
                accessToken: account.accessToken,
              })
              if (instanceUrl) {
                updates.scope = withSalesforceInstanceScope(instanceUrl, account.scope)
              }
            }

            if (Object.keys(updates).length > 0) {
              await db.update(schema.account).set(updates).where(eq(schema.account.id, account.id))
            }
          }

          if (isMicrosoftProvider(account.providerId)) {
            await db
              .update(schema.account)
              .set({ refreshTokenExpiresAt: getMicrosoftRefreshTokenExpiry() })
              .where(eq(schema.account.id, account.id))
          }

          try {
            PlatformEvents.oauthConnected({
              userId: account.userId,
              provider: account.providerId,
            })
          } catch {
            // Telemetry should not fail the operation
          }
        },
      },
      update: {
        /**
         * Relinking an identity that already has a row updates it in place instead of creating
         * one, and keeps the old refresh token when the provider issues none, so the fresh
         * authorization has to clear the failures recorded against the old grant explicitly.
         */
        after: async (account, context) => {
          const path = context?.path
          if (!path?.startsWith('/oauth2/callback/') && !path?.startsWith('/callback/')) return
          // Fails the callback only if this statement fails, so a reconnect never reports
          // success while the old revocation still blocks the credential.
          await clearRecordedRevocation(account.id)
        },
      },
    },
    session: {
      create: {
        before: prepareSessionForCreation,
      },
      update: {
        /**
         * Better Auth's sliding refresh rewrites `expiresAt` to
         * `now + expiresIn` (30 days), which would silently stretch a
         * policy-shortened session back out — re-clamp on every refresh.
         * The current session row is read from the endpoint context; when
         * it is unavailable (non-refresh update paths) the update passes
         * through untouched and the next refresh re-clamps.
         */
        before: async (data, ctx) => {
          if (!data.expiresAt) return { data }
          const current = ctx?.context?.session?.session
          if (!current) return { data }
          const expiresAt = await clampExpiryForSession(
            { ...current, expiresAt: new Date(data.expiresAt) },
            undefined,
            getAuthDatabase()
          )
          return { data: { ...data, expiresAt } }
        },
      },
    },
  },
  account: {
    accountLinking: {
      enabled: true,
      allowDifferentEmails: true,
      requireLocalEmailVerified: false,
      /**
       * Only providers that verify email ownership may auto-link to an existing
       * account during sign-in. Integration connectors are deliberately absent:
       * they connect through the authenticated `/oauth2/link` flow, which binds
       * to the current session user and never consults this list. `microsoft` is
       * also excluded because it authenticates against the multi-tenant
       * `/common/` endpoint where the email claim is attacker-controllable;
       * leaving it trusted would bypass the email-verified check and allow
       * nOAuth account takeover. Microsoft sign-in still works — it just links
       * to an existing account only when the IdP asserts a verified email.
       */
      trustedProviders: [
        'google',
        'github',
        'email-password',
        ...SSO_TRUSTED_PROVIDERS,
        ...additionalTrustedSsoProviders,
      ],
    },
  },
  /**
   * SSO is deliberately outside the registration gate: it runs on
   * `/sign-in/sso` against admin-configured, domain-verified providers, which
   * is its own allowlist.
   */
  socialProviders: applyRegistrationGate(
    {
      ...(!isGithubAuthDisabled && {
        github: {
          clientId: env.GITHUB_CLIENT_ID as string,
          clientSecret: env.GITHUB_CLIENT_SECRET as string,
          scope: ['user:email', 'repo'],
        },
      }),
      ...(!isGoogleAuthDisabled && {
        google: {
          clientId: env.GOOGLE_CLIENT_ID as string,
          clientSecret: env.GOOGLE_CLIENT_SECRET as string,
          scope: [
            'https://www.googleapis.com/auth/userinfo.email',
            'https://www.googleapis.com/auth/userinfo.profile',
          ],
        },
      }),
      ...(!isMicrosoftAuthDisabled &&
        env.MICROSOFT_CLIENT_ID &&
        env.MICROSOFT_CLIENT_SECRET &&
        microsoftSignInOptions && {
          microsoft: {
            clientId: env.MICROSOFT_CLIENT_ID,
            clientSecret: env.MICROSOFT_CLIENT_SECRET,
            scope: ['openid', 'profile', 'email'],
            /**
             * `/common/` otherwise silently reuses whichever Microsoft session
             * the browser holds, stranding the user on an orphan Sim account
             * under their personal address.
             */
            prompt: 'select_account' as const,
            mapProfileToUser: mapMicrosoftProfileToUser,
            ...microsoftSignInOptions,
          },
        }),
    },
    isSelfServeRegistrationClosed
  ),
  emailVerification: {
    autoSignInAfterVerification: true,
    /** The login form sends an unverified account to a page that says a code was emailed. */
    sendOnSignIn: true,
    afterEmailVerification: async (user) => {
      if (isHosted && user.email) {
        try {
          const html = await renderWelcomeEmail(user.name || undefined)
          const { from, replyTo } = getPersonalEmailFrom()

          await sendEmail({
            to: user.email,
            subject: getEmailSubject('welcome'),
            html,
            from,
            replyTo,
            emailType: 'transactional',
          })

          logger.info('[emailVerification.afterEmailVerification] Welcome email sent', {
            userId: user.id,
          })
        } catch (error) {
          logger.error('[emailVerification.afterEmailVerification] Failed to send welcome email', {
            userId: user.id,
            error,
          })
        }

        try {
          await scheduleLifecycleEmail({
            userId: user.id,
            type: 'onboarding-followup',
            delayDays: 5,
          })
        } catch (error) {
          logger.error(
            '[emailVerification.afterEmailVerification] Failed to schedule onboarding followup email',
            { userId: user.id, error }
          )
        }
      }
    },
  },
  emailAndPassword: {
    enabled: true,
    /**
     * Same `REGISTRATION_MODE` decision that hides the email/password signup form
     * (anything but `open`). Blocks /sign-up/email at the better-auth layer so
     * ripping out the frontend form cannot be bypassed by calling the endpoint
     * directly. Existing users can still sign in unless the mode also turns
     * email/password off (the `no-email*` gate in the before hook).
     */
    disableSignUp: !isEmailSignupAllowed,
    requireEmailVerification: isEmailVerificationEffectivelyEnabled(),
    /**
     * When someone signs up with an already-registered email, better-auth returns a
     * generic success response (OWASP enumeration protection) instead of leaking that
     * the account exists. This callback notifies the real account owner out-of-band,
     * mirroring the privacy-preserving forget-password flow. Errors are swallowed so the
     * response is indistinguishable from a genuine new sign-up.
     */
    onExistingUserSignUp: async ({ user }: { user: User }) => {
      try {
        const html = await renderExistingAccountEmail(user.name || '')
        const result = await sendEmail({
          to: user.email,
          subject: getEmailSubject('existing-account'),
          html,
          from: getFromEmailAddress(),
          emailType: 'transactional',
        })
        if (!result.success) {
          logger.warn('[onExistingUserSignUp] Failed to send existing-account email', {
            message: result.message,
          })
        }
      } catch (error) {
        logger.error('[onExistingUserSignUp] Error sending existing-account email', { error })
      }
    },
    /**
     * The synthetic user returned for the generic duplicate-sign-up response must carry
     * the exact same set of returned fields a real freshly-created user would, otherwise
     * the differing response shape re-opens the enumeration oracle. The admin plugin
     * (always loaded) adds role/banned/banReason/banExpires, and the Stripe plugin — loaded
     * only when billing is enabled — adds stripeCustomerId (null on a new user).
     */
    customSyntheticUser: ({
      coreFields,
      additionalFields,
      id,
    }: {
      coreFields: {
        name: string
        email: string
        emailVerified: boolean
        image: string | null
        createdAt: Date
        updatedAt: Date
      }
      additionalFields: Record<string, unknown>
      id: string
    }) => ({
      ...coreFields,
      role: 'user',
      banned: false,
      banReason: null,
      banExpires: null,
      ...(stripeBilling ? { stripeCustomerId: null } : {}),
      ...additionalFields,
      id,
    }),
    sendResetPassword: sendPasswordResetEmail,
    /**
     * Re-sweeps sessions after `onPasswordReset`, catching one created while it ran (e.g. a social
     * sign-in).
     */
    revokeSessionsOnPasswordReset: true,
    /**
     * Sessions go first: OAuth issuance references its session, so once they are deleted no new
     * grant can be minted behind the sweep. A failure fails the reset, and the retry from a new
     * link redoes the revocation.
     */
    onPasswordReset: async ({ user: resetUser }, request) => {
      await db.delete(schema.session).where(eq(schema.session.userId, resetUser.id))
      await revokeUserOAuthGrants(resetUser.id)
      await clearFailedSignIns(resetUser.email)
      /** Sim's reset route calls the library without its request, which the ambient context holds. */
      const requestHeaders = request?.headers ?? getRequestContext()?.headers
      await recordPasswordResetAudit({
        kind: 'completed',
        userId: resetUser.id,
        request: requestHeaders && { headers: requestHeaders },
      })
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      try {
        /** Refuse provider calls when user authentication is disabled without blocking connector OAuth. */
        if (
          ((ctx.path.startsWith('/oauth2/') &&
            ctx.path !== '/oauth2/link' &&
            !ctx.path.startsWith('/oauth2/callback/')) ||
            ctx.path === '/.well-known/oauth-authorization-server') &&
          isAuthDisabled
        ) {
          throw new APIError('NOT_FOUND', { message: 'OAuth provider is not enabled' })
        }

        /**
         * Better Auth 1.6.27 re-enters OAuth authorization when its own session
         * refresh sets a cookie, issuing a second code that is never returned.
         * Suppressing sliding renewal only for this request prevents the orphan;
         * the next ordinary session request can still renew the same session.
         */
        if (ctx.path === '/oauth2/authorize') await setShouldSkipSessionRefresh(true)
        if (isSsoCallbackPath(ctx.path)) await recordSsoStartingApproval(ctx)

        /**
         * Restrict the unauthenticated sign-in endpoints to first-party login
         * providers. Better Auth registers every generic-OAuth integration
         * connector as a social provider, so without this guard `microsoft-ad`,
         * `salesforce`, `jira`, and the rest are reachable through
         * `/sign-in/social` and `/sign-in/oauth2` and can mint a session for any
         * user by email (nOAuth account takeover). Connectors are connected only
         * through the authenticated `/oauth2/link` flow, which is unaffected.
         */
        if (ctx.path === '/sign-in/social' || ctx.path === '/sign-in/oauth2') {
          const requestedProviderId = getRequestedSignInProviderId(ctx.path, ctx.body)
          if (!isSignInProviderAllowed(requestedProviderId)) {
            throw new APIError('FORBIDDEN', {
              message:
                'This provider can only be connected from a signed-in account and cannot be used to sign in.',
            })
          }
        }

        /**
         * permission-group-enforced: oauth_apps.use, cli.use, oauth_apps.client — account-level
         * authorization uses the default group; token issuance rechecks it later.
         * Explicit denial remains available even when access has been withheld.
         */
        if (
          ctx.path === '/oauth2/authorize' ||
          (ctx.path === '/oauth2/consent' && ctx.body?.accept === true)
        ) {
          const session = await getSessionFromCtx(ctx)
          const userId = session?.user?.id
          if (userId) {
            // Opening the consent screen connects nothing yet, so only consenting is recorded.
            const attempt = ctx.path === '/oauth2/consent' ? 'oauth_apps.connect' : undefined
            if (
              await isCapabilityWithheldForUser(userId, 'oauth_apps.use', {
                grants: true,
                attempt,
              })
            ) {
              throw new APIError('FORBIDDEN', {
                message: capabilityRefusal('oauth_apps.use'),
                error: 'access_denied',
                error_description: capabilityRefusal('oauth_apps.use'),
              })
            }
            const isCli =
              ctx.path === '/oauth2/authorize'
                ? ctx.query?.client_id === SIM_CLI_CLIENT_ID
                : consentRequestNamesClient(ctx.body?.oauth_query, SIM_CLI_CLIENT_ID)
            if (
              isCli &&
              (await isCapabilityWithheldForUser(userId, 'cli.use', {
                grants: true,
                attempt,
              }))
            ) {
              throw new APIError('FORBIDDEN', {
                message: capabilityRefusal('cli.use'),
                error: 'access_denied',
                error_description: capabilityRefusal('cli.use'),
              })
            }
            const clientIds =
              ctx.path === '/oauth2/authorize'
                ? [ctx.query?.client_id].filter((id): id is string => typeof id === 'string')
                : consentRequestClientIds(ctx.body?.oauth_query)
            for (const clientId of clientIds) {
              if (
                await isOAuthClientWithheldForUser(userId, clientId, {
                  attempt,
                })
              ) {
                throw new APIError('FORBIDDEN', {
                  message: capabilityRefusal('oauth_apps.client'),
                  error: 'access_denied',
                  error_description: capabilityRefusal('oauth_apps.client'),
                })
              }
            }
          }
        }

        if (ctx.path === '/oauth2/link' && typeof ctx.body?.providerId === 'string') {
          const cloudRestriction = getOAuthServiceCloudRestriction(ctx.body.providerId, env)
          if (cloudRestriction) {
            throw new APIError('BAD_REQUEST', { message: cloudRestriction })
          }
        }

        if (
          ctx.path === '/oauth2/link' &&
          ctx.body?.providerId === MICROSOFT_DATAVERSE_PROVIDER_ID
        ) {
          try {
            assertMicrosoftDataverseOAuthLinkRequest(
              ctx.body.callbackURL,
              ctx.body.scopes,
              getCanonicalScopesForProvider(MICROSOFT_DATAVERSE_PROVIDER_ID)
            )
          } catch (error) {
            throw new APIError('BAD_REQUEST', {
              message: getErrorMessage(error, 'Invalid Dataverse OAuth request'),
            })
          }
        }

        if (ctx.path.startsWith('/sign-up') && isSelfServeRegistrationClosed)
          throw new APIError('FORBIDDEN', {
            message: 'Registration is disabled, please contact your admin.',
          })

        if (!isEmailPasswordAuthEnabled) {
          const emailPasswordPaths = ['/sign-in/email', '/sign-up/email', '/email-otp']
          if (emailPasswordPaths.some((path) => ctx.path.startsWith(path)))
            throw new APIError('FORBIDDEN', {
              message: 'Email/password authentication is disabled. Please use SSO to sign in.',
            })
        }

        const isSignIn = ctx.path.startsWith('/sign-in')
        const isSignUp = ctx.path.startsWith('/sign-up')

        if (isSignIn || isSignUp) {
          const accessControl = await getAccessControlConfig()
          // Better Auth validates the body after this hook; a non-string email falls through to its 400.
          const requestEmail =
            typeof ctx.body?.email === 'string' ? ctx.body.email.toLowerCase() : undefined

          // Banning an existing account is owned by better-auth's admin plugin (a
          // `session.create.before` hook that blocks banned users at sign-in across
          // all providers), so it is not re-checked here.

          // Early refusal only: a social sign-in has no email in the body here, so the user and
          // session create hooks are what enforce this for every method.
          if (requestEmail && !isEmailAdmittedByAccessControl(requestEmail, accessControl)) {
            throw new APIError('FORBIDDEN', {
              code: ACCESS_RESTRICTED_ERROR_CODE,
              message: ACCESS_RESTRICTED_MESSAGE,
            })
          }

          if (
            ctx.path === '/sign-in/email' &&
            requestEmail &&
            typeof ctx.body.password === 'string'
          ) {
            await assertSignInNotLocked(requestEmail)
          }

          if (
            isSignupMxValidationEnabled &&
            ctx.path.startsWith('/sign-up/email') &&
            requestEmail
          ) {
            const mxCheck = await validateSignupEmailMx(
              requestEmail,
              accessControl.blockedEmailMxHosts
            )
            if (!mxCheck.allowed) {
              throw new APIError('FORBIDDEN', {
                message: 'Sign-ups from this email domain are not allowed.',
              })
            }
          }
        }

        /**
         * Personal checkout guard. The Stripe plugin's `authorizeReference`
         * only runs for organization references (it skips references equal to
         * the session user), so personal checkout admission lives here. It
         * prevents both a duplicate checkout while Stripe payment is pending
         * and a personal plan for someone already covered by an organization.
         */
        if (isBillingEnabled && ctx.path === '/subscription/upgrade') {
          const session = await getSessionFromCtx(ctx)
          const sessionUserId = session?.user?.id
          if (sessionUserId) {
            const requestBody = ctx.body ?? {}
            assertSelfServeCheckoutRequest(requestBody)
            const referenceId = resolveCheckoutReferenceId(
              requestBody,
              sessionUserId,
              getActiveOrganizationId(session)
            )
            if (referenceId) {
              const checkoutAdmissionClaim = await claimCheckoutAdmission(referenceId)
              try {
                if (isPersonalCheckoutRequest(requestBody, sessionUserId)) {
                  await assertPersonalCheckoutAllowed(sessionUserId)
                }
              } catch (error) {
                await releaseCheckoutAdmission(checkoutAdmissionClaim)
                throw error
              }
              return { context: { billingCheckoutAdmissionClaim: checkoutAdmissionClaim } }
            }
          }
        }

        if (ctx.path === '/sign-out') {
          const session = await getSessionFromCtx(ctx)
          return { context: { authenticationAuditLogoutUserId: session?.user?.id } }
        }
        const securityAudit = await captureAuthenticationSecurityAudit({
          path: ctx.path,
          resolveActor: async () => {
            const session = await getSessionFromCtx(ctx)
            if (!session?.user || !session.session) return null
            return {
              userId: session.user.id,
              sessionId: session.session.id,
              role: session.user.role,
              impersonatedBy: session.session.impersonatedBy,
            }
          },
          requestedUserId: ctx.body?.userId,
          requestedToken:
            ctx.path === '/admin/revoke-user-session' ? ctx.body?.sessionToken : ctx.body?.token,
        })
        if (securityAudit) return { context: { authenticationSecurityAudit: securityAudit } }
        return
      } catch (error) {
        await recordAuthenticationAudit({
          path: ctx.path,
          email: ctx.body?.email,
          providerId: ctx.params?.providerId,
          returned: error,
          request: auditRequestOf(ctx),
        })
        throw error
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path === '/sign-in/email' && ctx.context.newSession) {
        await clearFailedSignIns(ctx.context.newSession.user.email)
      }

      /**
       * A new account's password was just set in this browser. A sign-up for a registered address
       * returns a stand-in user whose id names no one, so both get the same cookie.
       */
      const returned = ctx.context.returned
      if (
        ctx.path === '/sign-up/email' &&
        isRecordLike(returned) &&
        isRecordLike(returned.user) &&
        typeof returned.user.id === 'string'
      ) {
        await rememberPasswordProof(ctx, returned.user.id)
      }

      /** Better Auth refuses an unverified account only once its password matched. */
      if (
        ctx.path === '/sign-in/email' &&
        isAPIError(returned) &&
        returned.body?.code === 'EMAIL_NOT_VERIFIED' &&
        typeof ctx.body?.email === 'string'
      ) {
        const found = await ctx.context.internalAdapter.findUserByEmail(ctx.body.email)
        if (found) await rememberPasswordProof(ctx, found.user.id)
      }

      if (
        ctx.path === '/change-password' &&
        ctx.body?.revokeOtherSessions === true &&
        isRecordLike(ctx.context.returned) &&
        typeof ctx.context.returned.token === 'string' &&
        ctx.context.newSession?.user.id
      ) {
        await revokeUserOAuthGrants(ctx.context.newSession.user.id)
      }

      if (ctx.path === '/oauth2/link' && ctx.body?.providerId === 'apollo') {
        const returned = ctx.context.returned
        if (isRecordLike(returned) && typeof returned.url === 'string') {
          ctx.context.returned = { ...returned, url: formatApolloAuthorizationUrl(returned.url) }
        }
      }

      if (ctx.path === '/oauth2/consent' && ctx.body?.accept === true) {
        await recordConsentAudit(ctx)
      }

      if (isBillingEnabled) await recordCustomerRestoreAfterHook(ctx)

      const recordFinalAuthenticationResult = async (
        admittedSsoProviderId?: string,
        ssoAdmissionCompleted = false
      ) => {
        const auditContext = ctx as typeof ctx & {
          authenticationAuditLogoutUserId?: string
          authenticationSecurityAudit?: AuthenticationSecurityAuditSnapshot
        }
        await recordAuthenticationSecurityAudit({
          snapshot: auditContext.authenticationSecurityAudit,
          returned: ctx.context.returned,
          request: auditRequestOf(ctx),
        })
        /**
         * A sign-in that still owes a second factor has not happened yet: the guard plugin, which
         * runs after this hook, replaces its session with a challenge. The login is recorded when
         * the code is proven (see `recordTwoFactorAudit`), and the challenge itself here.
         */
        const awaitingSecondFactor = (await pendingSecondFactor(ctx)) !== null
        return recordAuthenticationAudit({
          path: ctx.path,
          userId: ctx.context.newSession?.user?.id,
          awaitingSecondFactor,
          resolvedUserId: getSessionSubject(ctx.context),
          email: ctx.body?.email,
          logoutUserId: auditContext.authenticationAuditLogoutUserId,
          providerId: admittedSsoProviderId ?? ctx.params?.providerId ?? ctx.params?.id,
          ssoAdmissionCompleted,
          returned: ctx.context.returned,
          redirectLocation: ctx.context.responseHeaders?.get('location'),
          request: auditRequestOf(ctx),
        })
      }
      if (isBillingEnabled && ctx.path === '/subscription/upgrade') {
        const checkoutContext = ctx as typeof ctx & {
          billingCheckoutAdmissionClaim?: CheckoutAdmissionClaim
        }
        if (checkoutContext.billingCheckoutAdmissionClaim) {
          await releaseCheckoutAdmission(checkoutContext.billingCheckoutAdmissionClaim)
        }
      }

      if (!isSsoEnabled) {
        await recordFinalAuthenticationResult()
        return
      }
      const providerId = await resolveSsoCallbackProvider(ctx)
      const newSession = ctx.context.newSession
      if (!isSsoCallbackPath(ctx.path) || !newSession?.session || !newSession.user) {
        await recordFinalAuthenticationResult(providerId)
        return
      }

      let admissionErrorCode: string | null = null
      try {
        if (!providerId)
          throw new Error('SSO callback minted a session without a resolvable provider')
        const admission = await admitSsoUser.execute({
          principal: {
            kind: 'session',
            userId: newSession.user.id,
            sessionId: newSession.session.id,
          },
          input: { providerId, startingApproval: await getSsoStartingApproval() },
        })

        if (admission.kind === 'denied') {
          admissionErrorCode =
            SSO_ADMISSION_ERROR_CODES[admission.reason] ?? 'sso_provisioning_failed'
          logger.warn('Rejected SSO organization admission', {
            userId: newSession.user.id,
            providerId,
            reason: admission.reason,
          })
        } else if (admission.kind === 'provisioned' || admission.kind === 'already-member') {
          const expiresAt = await clampExpiryForSession(
            newSession.session,
            admission.organizationId
          )
          const updatedSession = await ctx.context.internalAdapter.updateSession(
            newSession.session.token,
            {
              activeOrganizationId: admission.organizationId,
              ...(expiresAt ? { expiresAt } : {}),
            }
          )
          if (!updatedSession) {
            admissionErrorCode = 'sso_provisioning_failed'
            logger.error('Failed to activate organization on the new SSO session', {
              userId: newSession.user.id,
              providerId,
              organizationId: admission.organizationId,
            })
          } else {
            deleteSessionCookie(ctx, true)
            await setSessionCookie(ctx, {
              session: updatedSession,
              user: newSession.user,
            })
          }
        }
      } catch (error) {
        admissionErrorCode = 'sso_provisioning_failed'
        logger.error('SSO organization admission failed', {
          userId: newSession.user.id,
          providerId,
          error,
        })
      }

      if (!admissionErrorCode) {
        await recordFinalAuthenticationResult(providerId, true)
        return
      }

      await recordAuthenticationAudit({
        path: ctx.path,
        userId: newSession.user.id,
        providerId,
        failureReason: 'sso_admission_denied',
        request: auditRequestOf(ctx),
      })

      try {
        await ctx.context.internalAdapter.deleteSession(newSession.session.token)
      } catch (error) {
        logger.error('Failed to delete rejected SSO session', {
          userId: newSession.user.id,
          providerId,
          sessionId: newSession.session.id,
          error,
        })
      }
      deleteSessionCookie(ctx)
      throw ctx.redirect(
        buildSsoAdmissionErrorUrl(admissionErrorCode, ctx.context.responseHeaders?.get('location'))
      )
    }),
  },
  plugins: [
    ...(env.TURNSTILE_SECRET_KEY
      ? [
          captcha({
            provider: 'cloudflare-turnstile',
            secretKey: env.TURNSTILE_SECRET_KEY,
            endpoints: ['/sign-up/email'],
          }),
        ]
      : []),
    admin(),
    /**
     * Before `oauthProvider`, whose after hook resumes an MCP authorization on a fresh sign-in:
     * a challenged sign-in clears the new session, so nothing resumes until the code is proven.
     * Users without a password (Google, GitHub, SSO) can enroll too; changing an existing
     * enrollment needs a current code instead (see `twoFactorGuardPlugin`).
     */
    twoFactor({
      issuer: TWO_FACTOR_ISSUER,
      allowPasswordless: true,
    }),
    twoFactorGuardPlugin(),
    oneTimeToken({
      /**
       * Minutes, and deliberately close to zero. A one-time token redeems through
       * `/one-time-token/verify`, which answers with a session cookie for the session the
       * token points at — so an unredeemed token is a bearer credential for that session
       * until it expires, and its lifetime is the only thing bounding that. Nothing here
       * needs a long one: the socket handshake mints a fresh token inside the Socket.IO
       * `auth` callback and sends it in that same attempt, and the desktop handoff writes its
       * own row with its own expiry, which `/one-time-token/verify` reads off the row rather
       * than from this option (see lib/auth/desktop-handoff.ts).
       */
      expiresIn: 2,
    }),
    customSession(async ({ user, session }) => ({
      user,
      session,
    })),
    emailOTP({
      sendVerificationOTP: async (data) => {
        if (!isEmailVerificationEnabled) {
          logger.info('Skipping email verification')
          return
        }
        try {
          if (!data.email) {
            throw new Error('Email is required')
          }

          const validation = quickValidateEmail(data.email)
          if (!validation.isValid) {
            logger.warn('Email validation failed', {
              email: data.email,
              reason: validation.reason,
              checks: validation.checks,
            })
            throw new Error(
              validation.reason ||
                "We are unable to deliver the verification email to that address. Please make sure it's valid and able to receive emails."
            )
          }

          const html = await renderOTPEmail(data.otp, data.type)

          const result = await sendEmail({
            to: data.email,
            subject: getEmailSubject(data.type),
            html,
            from: getFromEmailAddress(),
            emailType: 'transactional',
          })

          if (!result.success) {
            throw new Error(`Failed to send verification code: ${result.message}`)
          }
        } catch (error) {
          logger.error('Error sending verification code:', {
            error,
            email: data.email,
          })
          throw error
        }
      },
      /**
       * Without this, /sign-in/email-otp auto-registers any unknown email —
       * bypassing the signup gate entirely (no captcha, no /sign-up path).
       * Gated by the same `REGISTRATION_MODE` decision as the signup form
       * (anything but `open`, which covers the `closed*` modes whose /sign-up
       * path check has the same blind spot); when set, better-auth also
       * silently skips sending OTPs to unknown emails (enumeration-safe) while
       * existing users keep OTP sign-in.
       */
      disableSignUp: !isEmailSignupAllowed,
      sendVerificationOnSignUp: false,
      otpLength: 6, // Explicitly set the OTP length
      expiresIn: 15 * 60, // 15 minutes in seconds
      overrideDefaultEmailVerification: true,
    }),
    genericOAuth({
      config: buildConnectorProviders().map(withConnectDraftOutboundScope),
    }),
    oauthAttemptPurposePlugin(),
    /**
     * Sim as an OAuth 2.0 authorization server (auth-code + PKCE, refresh
     * rotation). Tokens are opaque and stored hashed, so revoking an app in
     * settings takes effect on the next request. `sim logout` deletes the
     * stable family for that login, including access tokens issued before an
     * earlier rotation. This is an OAuth API-authorization surface, not an
     * OpenID Connect identity provider; `disableJwtPlugin` keeps JWT/JWKS and
     * ID-token semantics out of the advertised protocol. Public registration
     * serves MCP clients: a registered client may request the Sim API and
     * Search families, every grant is consented to, and a grant bound to an MCP
     * resource is narrowed to the family that resource allows (see
     * `oauth-resource.ts`). First-party clients are operator-created.
     */
    ...(!isAuthDisabled
      ? [
          oauthProvider({
            loginPage: '/oauth/sign-in',
            consentPage: '/oauth/consent',
            scopes: [...OAUTH_SCOPES],
            grantTypes: ['authorization_code', 'refresh_token'],
            /**
             * Lets the consent page resolve the display-safe client metadata
             * through the plugin's signed-query endpoint. The endpoint remains
             * unusable for handwritten or expired authorization URLs because
             * Better Auth verifies `oauth_query` before reading the client.
             */
            allowPublicClientPrelogin: true,
            allowDynamicClientRegistration: true,
            allowUnauthenticatedClientRegistration: true,
            clientRegistrationAllowedScopes: [...OAUTH_PUBLIC_REGISTRATION_SCOPES],
            clientRegistrationDefaultScopes: [...OAUTH_PUBLIC_REGISTRATION_SCOPES],
            customTokenResponseFields: bindOAuthIssuedResource,
            /**
             * Client-management endpoints remain operator-only. Public registration
             * has its own bounded Search-only route and cannot inherit a browser
             * session or request management privileges.
             *
             * The consent page's client lookup is unaffected:
             * `public-client-prelogin` does not consult this hook and instead
             * requires the signed authorization query.
             */
            clientPrivileges: () => false,
            /**
             * Opaque access tokens let Settings revoke every token for an app
             * on the next request and let `sim logout` revoke one independent
             * login family, including access tokens from earlier rotations. A
             * JWT would remain valid until it lapsed regardless of the delete.
             *
             * Better Auth requires reversibly encrypted client secrets in its
             * disabled-JWT mode; selecting `hashed` is refused at provider
             * construction. `storeClientSecret` therefore stays at the
             * plugin's `encrypted` default, under `BETTER_AUTH_SECRET`, and
             * `create-oauth-client.ts` writes secrets the same way.
             */
            disableJwtPlugin: true,
            storeTokens: { hash: hashOAuthToken },
            prefix: {
              opaqueAccessToken: OAUTH_ACCESS_TOKEN_PREFIX,
              refreshToken: OAUTH_REFRESH_TOKEN_PREFIX,
            },
            accessTokenExpiresIn: OAUTH_ACCESS_TOKEN_TTL_SECONDS,
            refreshTokenExpiresIn: OAUTH_REFRESH_TOKEN_TTL_SECONDS,
            codeExpiresIn: OAUTH_CODE_TTL_SECONDS,
          }),
          oauthResourcePlugin(),
        ]
      : []),
    /**
     * Include SSO plugin when enabled. Resolved through `isSsoEnabled` rather
     * than the raw env var so the `ENTERPRISE_ENABLED` suite switch registers
     * the plugin too — reading `env.SSO_ENABLED` here would leave the settings
     * section visible and SSO entitlement passing while sign-in silently had no
     * SSO provider behind it.
     */
    ...(isSsoEnabled ? [configuredSsoPlugin] : []),
    ...(stripeBilling
      ? [
          stripe({
            stripeClient: stripeBilling.client,
            stripeWebhookSecret: stripeBilling.webhookSecret,
            createCustomerOnSignUp: true,
            onCustomerCreate: async ({ stripeCustomer, user }) => {
              logger.info('[onCustomerCreate] Stripe customer created', {
                stripeCustomerId: stripeCustomer.id,
                userId: user.id,
              })
            },
            subscription: {
              enabled: true,
              // Enterprise is issued by the team, never checked out, so the plugin never offers it.
              plans: getPlans().filter((plan) => !isEnterprise(plan.name)),
              authorizeReference: async ({ user, referenceId, action }, ctx) => {
                const body: unknown = ctx?.body
                const requestedPlan =
                  typeof body === 'object' &&
                  body !== null &&
                  'plan' in body &&
                  typeof body.plan === 'string'
                    ? body.plan
                    : undefined
                return await authorizeSubscriptionReference(
                  user.id,
                  referenceId,
                  action,
                  requestedPlan
                )
              },
              getCheckoutSessionParams: async ({ user, plan, subscription }, _request, ctx) => {
                const checkoutMetadata: unknown = ctx.body?.metadata
                return {
                  params: {
                    allow_promotion_codes: true,
                    ...(await getProTrialCheckoutParams({
                      userId: user.id,
                      referenceId: subscription.referenceId,
                      planName: plan.name,
                      skipTrial: toRecord(checkoutMetadata)[SKIP_PRO_TRIAL_METADATA_KEY] === 'true',
                    })),
                  },
                }
              },
              onSubscriptionComplete: async ({
                event,
                stripeSubscription,
                subscription,
              }: {
                event: Stripe.Event
                stripeSubscription: Stripe.Subscription
                subscription: any
              }) => {
                await activateSubscription({
                  idempotencyKey: event.id,
                  stripeSubscription,
                  subscription,
                })
              },
              onSubscriptionUpdate: async ({
                event,
                subscription,
              }: {
                event: Stripe.Event
                subscription: any
              }) => {
                const stripeSubscription = event.data.object as Stripe.Subscription
                const { priceId, planFromStripe, isTeamPlan, isAnnual } =
                  resolvePlanFromStripeSubscription(stripeSubscription)

                const referenceOrganizationId = await getOrganizationIdForSubscriptionReference(
                  subscription.referenceId
                )
                const isUpgradeToTeam =
                  isTeamPlan && !isTeam(subscription.plan) && referenceOrganizationId == null

                logger.info('[onSubscriptionUpdate] Subscription updated', {
                  subscriptionId: subscription.id,
                  status: subscription.status,
                  dbPlan: subscription.plan,
                  planFromStripe,
                  isUpgradeToTeam,
                  isAnnual,
                  referenceId: subscription.referenceId,
                  referenceOrganizationId,
                })

                if (!planFromStripe) {
                  logUnresolvedStripePlan(
                    'onSubscriptionUpdate',
                    { subscriptionId: subscription.id, dbPlan: subscription.plan, priceId },
                    didSubscriptionPriceChange(stripeSubscription, event.data.previous_attributes)
                  )
                }

                const syncedPlan = await syncSubscriptionPlan(
                  subscription.id,
                  subscription.plan,
                  planFromStripe,
                  subscription.referenceId
                )

                /**
                 * All downstream processing keys off the plan the DB actually
                 * holds after the sync — a plan write refused by the org/plan
                 * invariant must not leak the rejected Stripe plan into org
                 * resolution, seat sync, or usage limits.
                 */
                const effectivePlanForTeamFeatures = syncedPlan ?? subscription.plan

                const subscriptionForOrg = {
                  ...subscription,
                  plan: effectivePlanForTeamFeatures,
                  enterpriseOperationId: stripeSubscription.metadata?.enterpriseOperationId ?? null,
                }

                let resolvedSubscription = subscription
                try {
                  resolvedSubscription =
                    await ensureOrganizationForTeamSubscription(subscriptionForOrg)

                  if (isUpgradeToTeam) {
                    logger.info(
                      '[onSubscriptionUpdate] Detected Pro -> Team upgrade, ensured organization creation',
                      {
                        subscriptionId: subscription.id,
                        originalPlan: subscription.plan,
                        newPlan: planFromStripe,
                        resolvedReferenceId: resolvedSubscription.referenceId,
                      }
                    )
                  }
                } catch (orgError) {
                  logger.error(
                    '[onSubscriptionUpdate] Failed to ensure organization for team subscription',
                    {
                      subscriptionId: subscription.id,
                      referenceId: subscription.referenceId,
                      dbPlan: subscription.plan,
                      planFromStripe,
                      isUpgradeToTeam,
                      error: toError(orgError).message,
                      stack: orgError instanceof Error ? orgError.stack : undefined,
                    }
                  )
                  throw orgError
                }

                if (isTeam(effectivePlanForTeamFeatures)) {
                  try {
                    const quantity = stripeSubscription.items?.data?.[0]?.quantity || 1

                    const result = await syncSeatsFromStripeQuantity(
                      resolvedSubscription.id,
                      resolvedSubscription.seats ?? null,
                      quantity
                    )

                    if (result.synced) {
                      logger.info('[onSubscriptionUpdate] Synced seat count from Stripe', {
                        subscriptionId: resolvedSubscription.id,
                        referenceId: resolvedSubscription.referenceId,
                        previousSeats: result.previousSeats,
                        newSeats: result.newSeats,
                      })
                    }
                  } catch (error) {
                    logger.error('[onSubscriptionUpdate] Failed to sync seat count', {
                      subscriptionId: resolvedSubscription.id,
                      referenceId: resolvedSubscription.referenceId,
                      error,
                    })
                  }
                }

                await writeBillingInterval(resolvedSubscription.id, isAnnual ? 'year' : 'month')
              },
              onSubscriptionDeleted: async ({
                event,
                subscription,
              }: {
                event: Stripe.Event
                stripeSubscription: Stripe.Subscription
                subscription: any
              }) => {
                logger.info('[onSubscriptionDeleted] Subscription deleted', {
                  eventId: event.id,
                  subscriptionId: subscription.id,
                  referenceId: subscription.referenceId,
                })

                try {
                  await handleSubscriptionDeleted(subscription, event.id)
                } catch (error) {
                  logger.error('[onSubscriptionDeleted] Failed to handle subscription deletion', {
                    eventId: event.id,
                    subscriptionId: subscription.id,
                    referenceId: subscription.referenceId,
                    error,
                  })
                  // Rethrow so the Stripe webhook retries — otherwise
                  // the final overage invoice, usage reset, org cleanup,
                  // and personal Pro restore can be permanently skipped.
                  throw error
                }
              },
            },
            onEvent: async (event: Stripe.Event) => {
              logger.info('[onEvent] Received Stripe webhook', {
                eventId: event.id,
                eventType: event.type,
              })

              try {
                switch (event.type) {
                  case 'invoice.payment_succeeded': {
                    await handleInvoicePaymentSucceeded(event)
                    break
                  }
                  case 'invoice.payment_failed': {
                    await handleInvoicePaymentFailed(event)
                    break
                  }
                  case 'customer.subscription.created':
                  case 'customer.subscription.updated': {
                    await handleStripeSubscriptionChange(event)
                    break
                  }
                  case 'checkout.session.completed': {
                    const trial = await enforceTrialCardEligibilityForCheckout(event.data.object)
                    if (trial) {
                      await sendCheckoutEmailAfterRetry(
                        event.id,
                        trial.subscription,
                        trial.stripeSubscription,
                        trial.verdict
                      )
                    }
                    await handleEnterpriseAutoPaySetup(event.data.object)
                    break
                  }
                  case 'checkout.session.expired': {
                    await handleAbandonedCheckout(event)
                    break
                  }
                  case 'customer.subscription.trial_will_end': {
                    await handleTrialWillEnd(event.data.object)
                    break
                  }
                  case 'charge.dispute.created': {
                    await handleChargeDispute(event)
                    break
                  }
                  case 'charge.dispute.closed': {
                    await handleDisputeClosed(event)
                    break
                  }
                  default:
                    logger.info('[onEvent] Ignoring unsupported webhook event', {
                      eventId: event.id,
                      eventType: event.type,
                    })
                    break
                }

                logger.info('[onEvent] Successfully processed webhook', {
                  eventId: event.id,
                  eventType: event.type,
                })
              } catch (error) {
                logger.error('[onEvent] Failed to process webhook', {
                  eventId: event.id,
                  eventType: event.type,
                  error,
                })
                throw error
              }
            },
          }),
        ]
      : []),
    ...(isOrganizationsEnabled
      ? [
          organization({
            allowUserToCreateOrganization: async () => false,
            disableOrganizationDeletion: true,
            requireEmailVerificationOnInvitation: isEmailVerificationEffectivelyEnabled(),
            organizationHooks: {
              afterCreateOrganization: async ({ organization, user }) => {
                logger.info('[organizationHooks.afterCreateOrganization] Organization created', {
                  organizationId: organization.id,
                  creatorId: user.id,
                })
              },
            },
          }),
        ]
      : []),
    nextCookies(),
  ],
})

async function getSessionImpl() {
  if (isAuthDisabled) {
    await ensureAnonymousUserExists()
    return recordSessionAuth(createAnonymousSession())
  }

  const hdrs = await headers()
  return recordSessionAuth(
    await enforceTwoFactorRequirement(
      await auth.api.getSession({
        headers: hdrs,
      })
    )
  )
}

type ResolvedSession = Awaited<ReturnType<typeof auth.api.getSession>>

/**
 * Signs out a member whose organization requires two-factor authentication they have not set up.
 * Sign-in already refuses such a session, so this catches the ones that predate the requirement or
 * the membership: someone who joined, or whose organization turned the requirement on, while
 * signed in. Every one of their sessions and OAuth grants ends together, through the same
 * revocation as removal and suspension, so an MCP client authorized from a session does not
 * outlive it; the app's stale-session recovery
 * then sends them to sign in, where they are asked to enroll. Every server read of the current session
 * goes through this — `getSession` and the desktop pages that read the session directly.
 *
 * A requirement that cannot be read leaves the session as it is. This is a sweep behind the
 * controls that fail closed — sign-in refuses an unenrolled member, and turning the requirement on
 * revokes their sessions and grants at once — while treating a session as signed out here starts
 * the app's stale-session recovery, which signs the person out: a database blip would end sessions
 * that comply. The next request that can read the requirement sweeps the session.
 */
export async function enforceTwoFactorRequirement(
  session: ResolvedSession
): Promise<ResolvedSession> {
  if (!session?.user?.id) return session
  /** Better Auth's inferred session type omits plugin fields; read them untyped. */
  const user: Record<string, unknown> = session.user
  const current: Record<string, unknown> = session.session
  if (user.twoFactorEnabled === true) return session
  /** Platform-admin impersonation stays available for supporting a member who cannot enroll. */
  if (current.impersonatedBy) return session
  /** Swallows a failed read as "no organization", the same leave-it-be answer the catch gives. */
  const organizationId = await getMemberOrganizationId(session.user.id)
  try {
    if (!(await isTwoFactorRequiredForOrganization(organizationId))) return session
    if (!needsTwoFactorSetup(await getTwoFactorState(session.user.id))) return session
  } catch (error) {
    logger.error('Could not check the organization two-factor requirement', {
      userId: session.user.id,
      organizationId,
      error,
    })
    return session
  }

  logger.warn('Revoking a session that does not meet its organization two-factor requirement', {
    userId: session.user.id,
    organizationId,
  })
  const { revoked } = await revokeAllUserSessions(session.user.id, { revokeOAuthGrants: true })
  /** Requests sent together all reach here; only the one that ended the sessions records it. */
  if (revoked > 0) {
    await recordTwoFactorSignOutAudit({ userId: session.user.id, sessionsRevoked: revoked })
  }
  return null
}

/**
 * Records a resolved session as the request's auth kind. Stamped here, where
 * every session is resolved, so the many routes that authenticate by calling
 * `getSession` directly are attributed without each one remembering to.
 */
function recordSessionAuth<T extends { user?: { id?: string }; session: { id: string } } | null>(
  session: T
): T {
  if (!session?.user?.id) return session
  setRequestAuth({ kind: 'session' }, { preserveExisting: true })
  /** Better Auth's inferred session type omits plugin fields; read them untyped. */
  const current: Record<string, unknown> = { ...session.session }
  setRequestSession({
    id: session.session.id,
    ...(typeof current.impersonatedBy === 'string'
      ? { impersonatedBy: current.impersonatedBy }
      : {}),
  })
  return session
}

export const getSession = cache(getSessionImpl)
