'use client'

import { useEffect, useState } from 'react'
import {
  AuthButton,
  AuthDivider,
  AuthEmailInput,
  AuthField,
  AuthHeader,
  AuthIdentity,
  AuthLinkButton,
  AuthNavPrompt,
  AuthStack,
  AuthStatusContent,
} from '@sim/auth-ui'
import { createLogger } from '@sim/logger'
import { useSearchParams } from 'next/navigation'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import { resolveSsoProviderContract } from '@/lib/api/contracts/auth'
import { client } from '@/lib/auth/client'
import {
  ACCESS_RESTRICTED_ERROR_CODE,
  ACCESS_RESTRICTED_MESSAGE,
  isAccessRestrictedRedirect,
} from '@/lib/auth/constants'
import { buildSsoErrorCallbackPath, readSsoErrorCode } from '@/lib/auth/sso/error-callback'
import { validateCallbackUrl } from '@/lib/core/security/input-validation'
import { isDesktopApp } from '@/lib/desktop'
import { quickValidateEmail } from '@/lib/messaging/email/validation'
import { captureClientEvent } from '@/lib/posthog/client'
import { DEFAULT_POST_AUTH_ROUTE } from '@/app/(auth)/auth-redirect'
import { AuthFormMessage, AuthLegalFooter, AuthSubmitButton } from '@/app/(auth)/components'
import { useHydrated } from '@/hooks/use-hydrated'

const logger = createLogger('SSOForm')
const SSO_SIGN_IN_ERROR = 'Failed to start SSO. Check your email and try again.'
const SSO_NO_PROVIDER_ERROR = 'No SSO provider is configured for this email domain. Ask your admin.'
const SSO_TEST_LINK_ERROR =
  'This sign-in link is not set up for your email domain. Ask your admin for the right link.'
/** Better Auth's one answer to every refused link, so it covers each reason Sim refuses one. */
const SSO_LINK_REFUSED_ERROR =
  "This provider can't sign in to your existing Sim account. The account may belong to another organization, or an organization owner may still need to approve the provider. Sign in another way, or ask your admin."
const SSO_ERROR_MESSAGES = {
  access_denied:
    'Your identity provider denied access. Try again, or ask your admin for access to Sim.',
  account_not_found: 'No account found. Ask your admin to set up SSO access.',
  sso_failed: 'Failed to sign in with SSO. Try again.',
  invalid_provider:
    'SSO could not be completed. Try again, or ask your admin to check the SSO setup.',
  sso_no_seats:
    'Your organization has no seats available. Ask an admin to add seats or remove an unused member.',
  sso_account_conflict:
    "This Sim account belongs to another organization, so this provider can't sign in to it. Sign in another way, or leave that organization first.",
  sso_owner_approval_required:
    "This provider can't sign in organization owners until an owner approves it. Sign in another way, then approve it in single sign-on settings.",
  'unable to link account': SSO_LINK_REFUSED_ERROR,
  unable_to_link_account: SSO_LINK_REFUSED_ERROR,
  sso_provisioning_failed:
    'SSO worked, but your organization access could not be set up, so you were not signed in. Try again or ask your admin.',
} as const

const validateEmailField = (emailValue: string): string[] => {
  const errors: string[] = []

  if (!emailValue || !emailValue.trim()) {
    errors.push('Email is required.')
    return errors
  }

  const validation = quickValidateEmail(emailValue.trim().toLowerCase())
  if (!validation.isValid) {
    errors.push(validation.reason || 'Enter a valid email address.')
  }

  return errors
}

/**
 * The desktop app cancels the navigation to the provider URL and restarts the sign-in in the system
 * browser, with the email prefilled from that URL's `login_hint`. Better Auth sets the hint only for
 * OIDC, so a SAML URL gets it here. It is appended as text because a signed SAML request covers the
 * exact encoding of its query.
 */
function withDesktopLoginHint(url: string, email: string): string {
  if (!isDesktopApp() || new URL(url).searchParams.has('login_hint')) return url
  return `${url}&login_hint=${encodeURIComponent(email)}`
}

interface SSOFormProps {
  /** `REGISTRATION_MODE` closes self-serve registration. Hides the signup cross-link, which `/signup` blocks. */
  registrationDisabled: boolean
  /** `REGISTRATION_MODE` leaves email/password sign-in on. Hides the email links when off. */
  emailPasswordEnabled: boolean
}

export default function SSOForm({ registrationDisabled, emailPasswordEnabled }: SSOFormProps) {
  const searchParams = useSearchParams()
  const errorCode = searchParams ? readSsoErrorCode(searchParams) : null
  const initialError = errorCode
    ? Object.hasOwn(SSO_ERROR_MESSAGES, errorCode)
      ? SSO_ERROR_MESSAGES[errorCode as keyof typeof SSO_ERROR_MESSAGES]
      : isAccessRestrictedRedirect(errorCode)
        ? ACCESS_RESTRICTED_MESSAGE
        : 'Failed to sign in with SSO. Try again.'
    : null

  return (
    <SSOFormContent
      key={searchParams?.toString() ?? ''}
      registrationDisabled={registrationDisabled}
      emailPasswordEnabled={emailPasswordEnabled}
      initialEmail={searchParams?.get('email') ?? ''}
      initialError={initialError}
      callbackParam={searchParams?.get('callbackUrl') ?? null}
      testProviderId={searchParams?.get('provider') || null}
    />
  )
}

interface SSOFormContentProps extends SSOFormProps {
  initialEmail: string
  initialError: string | null
  callbackParam: string | null
  /** A test sign-in link names the provider an administrator wants to try before making it primary. */
  testProviderId: string | null
}

function SSOFormContent({
  registrationDisabled,
  emailPasswordEnabled,
  initialEmail,
  initialError,
  callbackParam,
  testProviderId,
}: SSOFormContentProps) {
  const [isLoading, setIsLoading] = useState(false)
  const [email, setEmail] = useState(initialEmail)
  const [formError, setFormError] = useState(initialError)
  const [emailErrors, setEmailErrors] = useState<string[]>([])
  const [showEmailValidationError, setShowEmailValidationError] = useState(false)
  const [isHandedOff, setIsHandedOff] = useState(false)
  /**
   * Until React handles the form, submitting it reloads `/sso` with the address in the URL and
   * without the callback. A disabled button also stops Enter, even when a link prefilled the email.
   */
  const hydrated = useHydrated()

  /**
   * Derived during render rather than seeded into state from an effect: the
   * first painted frame otherwise carries the app-entry default, so the
   * "Sign in with email" and "Sign up" links briefly point at the wrong
   * destination on any deep link carrying `?callbackUrl=`.
   */
  const isCallbackValid = callbackParam !== null && validateCallbackUrl(callbackParam)
  const callbackUrl =
    callbackParam !== null && isCallbackValid ? callbackParam : DEFAULT_POST_AUTH_ROUTE
  const hasEmailError = showEmailValidationError && emailErrors.length > 0

  useEffect(() => {
    if (callbackParam !== null && !isCallbackValid) {
      logger.warn('Invalid callback URL detected and blocked:', { url: callbackParam })
    }
  }, [callbackParam, isCallbackValid])

  const handleEmailChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newEmail = e.target.value
    setEmail(newEmail)

    const errors = validateEmailField(newEmail)
    setFormError(null)
    setEmailErrors(errors)
    setShowEmailValidationError(false)
  }

  async function startSso(emailValue: string) {
    setIsLoading(true)
    setFormError(null)
    try {
      const safeCallbackUrl = callbackUrl

      /** Named explicitly; see `resolveSsoProviderContract` for why the domain lookup is not trusted. */
      let resolved: { providerId: string }
      try {
        resolved = await requestJson(resolveSsoProviderContract, {
          body: { email: emailValue, providerId: testProviderId ?? undefined },
        })
      } catch (error) {
        const noProvider = isApiClientError(error) && error.status === 404
        if (!noProvider) logger.error('SSO provider resolution failed', { error })
        const noProviderError = testProviderId ? SSO_TEST_LINK_ERROR : SSO_NO_PROVIDER_ERROR
        setFormError(noProvider ? noProviderError : SSO_SIGN_IN_ERROR)
        return
      }

      captureClientEvent('external_sign_in_started', { provider: 'sso', surface: 'sso_page' })
      const result = await client.signIn.sso({
        email: emailValue,
        providerId: resolved.providerId,
        callbackURL: safeCallbackUrl,
        errorCallbackURL: buildSsoErrorCallbackPath({
          callbackUrl: safeCallbackUrl,
          providerId: testProviderId,
        }),
        fetchOptions: {
          /** Runs before the client's own success hook, which navigates to `data.url`. */
          onSuccess: ({ data }) => {
            if (data?.url) data.url = withDesktopLoginHint(data.url, emailValue)
          },
        },
      })

      if (!result || result.error) {
        logger.error('SSO sign-in failed', { error: result?.error, email: emailValue })
        setFormError(
          result?.error?.code === ACCESS_RESTRICTED_ERROR_CODE
            ? ACCESS_RESTRICTED_MESSAGE
            : SSO_SIGN_IN_ERROR
        )
      } else if (isDesktopApp()) {
        // The desktop app finishes SSO in the system browser and leaves this page as it was.
        setIsHandedOff(true)
      }
    } catch (err) {
      logger.error('SSO sign-in failed', { error: err, email: emailValue })
      setFormError(SSO_SIGN_IN_ERROR)
    } finally {
      setIsLoading(false)
    }
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (isLoading) return
    setFormError(null)

    const formData = new FormData(e.currentTarget)
    const emailRaw = formData.get('email') as string
    const emailValue = emailRaw.trim().toLowerCase()

    const emailValidationErrors = validateEmailField(emailValue)
    setEmailErrors(emailValidationErrors)
    setShowEmailValidationError(emailValidationErrors.length > 0)
    if (emailValidationErrors.length > 0) return

    await startSso(emailValue)
  }

  if (isHandedOff) {
    const submittedEmail = email.trim().toLowerCase()
    return (
      <AuthStatusContent
        title='Continue in your browser'
        description='Sim opened a tab in your browser to finish signing in.'
        detail={
          <>
            <AuthIdentity
              email={submittedEmail}
              label='Signing in as'
              action={
                <AuthButton
                  variant='ghost'
                  disabled={isLoading}
                  onClick={() => setIsHandedOff(false)}
                >
                  Change
                </AuthButton>
              }
            />
            {formError && <AuthFormMessage type='error'>{formError}</AuthFormMessage>}
          </>
        }
      >
        <AuthButton
          variant='primary'
          fullWidth
          loading={isLoading}
          loadingLabel='Opening your browser...'
          onClick={() => void startSso(submittedEmail)}
        >
          Open browser again
        </AuthButton>
      </AuthStatusContent>
    )
  }

  return (
    <AuthStack>
      <AuthHeader title='Sign in with SSO' description='Enter your work email to continue' />
      <form onSubmit={onSubmit} className='au:space-y-5'>
        {formError && <AuthFormMessage type='error'>{formError}</AuthFormMessage>}
        <AuthField
          htmlFor='email'
          label='Work email'
          errors={showEmailValidationError ? emailErrors : undefined}
        >
          <AuthEmailInput
            id='email'
            name='email'
            type='email'
            required
            placeholder='Enter your work email'
            value={email}
            onChange={handleEmailChange}
            error={hasEmailError}
            disabled={isLoading}
          />
        </AuthField>
        <AuthSubmitButton
          loading={isLoading}
          loadingLabel='Redirecting to SSO provider...'
          disabled={!hydrated || email.trim().length === 0}
        >
          Continue with SSO
        </AuthSubmitButton>
      </form>
      {emailPasswordEnabled && (
        <>
          <AuthDivider label='Or' />
          <AuthLinkButton href={`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`} fullWidth>
            Sign in with email
          </AuthLinkButton>
        </>
      )}
      {emailPasswordEnabled && !registrationDisabled && (
        <AuthNavPrompt
          prompt="Don't have an account?"
          href={`/signup?callbackUrl=${encodeURIComponent(callbackUrl)}`}
          linkLabel='Sign up'
        />
      )}
      <AuthLegalFooter action='signing in' />
    </AuthStack>
  )
}
