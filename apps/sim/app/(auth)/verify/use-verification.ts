'use client'

import { useEffect, useRef, useState } from 'react'
import { createLogger } from '@sim/logger'
import { isValidEmailSyntax, normalizeEmail } from '@sim/utils/string'
import { useSearchParams } from 'next/navigation'
import { buildTwoFactorPagePath, readTwoFactorChallenge } from '@/components/two-factor'
import { client, useSession } from '@/lib/auth/client'
import { ACCESS_RESTRICTED_ERROR_CODE, SSO_REQUIRED_ERROR_CODE } from '@/lib/auth/constants'
import {
  type AppSession,
  extractSessionDataFromAuthClientResult,
} from '@/lib/auth/session-response'
import { validateCallbackUrl } from '@/lib/core/security/input-validation'
import {
  buildAuthCrossLink,
  DEFAULT_POST_AUTH_ROUTE,
  POST_AUTH_REDIRECT_STORAGE_KEY,
} from '@/app/(auth)/auth-redirect'

const logger = createLogger('useVerification')

/** Refusals that a right code can still meet, and that explain themselves. */
const POLICY_REFUSAL_CODES = new Set<string | undefined>([
  SSO_REQUIRED_ERROR_CODE,
  ACCESS_RESTRICTED_ERROR_CODE,
])

/** How long after a code is sent before another may be requested. */
const RESEND_COOLDOWN_SECONDS = 30

/**
 * Resolves the post-auth destination at the moment of redirect rather than
 * caching it in state.
 *
 * Both redirect sites run in the same commit as the effect that reads session
 * storage, so a cached value is still `null` when they fire and the stored
 * destination is silently replaced by the default entry. Reading here removes that
 * race. `redirectAfter` wins over the stored URL; anything failing callback
 * validation is discarded, and an unsafe stored value is evicted.
 */
function resolveRedirectUrl(redirectParam: string | null): string | null {
  let resolved: string | null = null

  const stored = sessionStorage.getItem(POST_AUTH_REDIRECT_STORAGE_KEY)
  if (stored && validateCallbackUrl(stored)) {
    resolved = stored
  } else if (stored) {
    logger.warn('Ignoring unsafe stored post-auth redirect URL', { url: stored })
    sessionStorage.removeItem(POST_AUTH_REDIRECT_STORAGE_KEY)
  }

  if (redirectParam) {
    if (validateCallbackUrl(redirectParam)) resolved = redirectParam
    else logger.warn('Ignoring unsafe redirectAfter parameter', { url: redirectParam })
  }

  return resolved
}

/**
 * Whether the server now has this browser's account as verified. A right code verifies the account
 * before a new session is created for it, so when a sign-in policy refuses that new session, the
 * one already open is still good. Reads only: the session is neither created nor extended.
 */
async function isSessionVerified(email: string): Promise<boolean> {
  try {
    const result = await client.getSession({
      query: { disableCookieCache: true, disableRefresh: true },
    })
    const user = (extractSessionDataFromAuthClientResult(result) as AppSession)?.user
    return user?.emailVerified === true && normalizeEmail(user.email) === email
  } catch (error) {
    logger.warn('Failed to read the session after a refused code', { error })
    return false
  }
}

/**
 * Mutually-exclusive phases of the email-OTP verification machine.
 * - `idle`: awaiting input
 * - `verifying`: a verify request is in flight
 * - `verified`: code accepted, redirecting
 * - `error`: last verify attempt failed (paired with `errorMessage`)
 */
type VerificationStatus = 'idle' | 'verifying' | 'verified' | 'error'

interface UseVerificationParams {
  hasEmailService: boolean
  isProduction: boolean
  isEmailVerificationEnabled: boolean
}

interface UseVerificationReturn {
  otp: string
  email: string
  /** A provider sign-in is waiting for this email to be verified, and there is no session yet. */
  isSignInWaiting: boolean
  /** Starts the sign-in over, still headed for the same destination. */
  signInHref: string
  status: VerificationStatus
  isResending: boolean
  /** Seconds until another code may be requested; 0 when it may be now. */
  resendCountdown: number
  errorMessage: string
  isOtpComplete: boolean
  hasEmailService: boolean
  isProduction: boolean
  isEmailVerificationEnabled: boolean
  /** A signed-in person was sent here to verify the account they already have. */
  hasAccount: boolean
  /** Where to go instead when this visit lets a signed-in person verify later, else null. */
  skipTo: string | null
  verifyCode: () => Promise<void>
  resendCode: () => void
  handleOtpChange: (value: string) => void
}

export function useVerification({
  hasEmailService,
  isProduction,
  isEmailVerificationEnabled,
}: UseVerificationParams): UseVerificationReturn {
  const searchParams = useSearchParams()
  const { data: session, isPending: isSessionPending, refetch: refetchSession } = useSession()
  const [otp, setOtp] = useState('')
  const [storedEmail, setStoredEmail] = useState('')
  const [status, setStatus] = useState<VerificationStatus>('idle')
  const [isResending, setIsResending] = useState(false)
  const [resendCountdown, setResendCountdown] = useState(0)
  const [errorMessage, setErrorMessage] = useState('')

  useEffect(() => {
    const storedEmail = sessionStorage.getItem('verificationEmail')
    if (storedEmail) setStoredEmail(storedEmail)
  }, [])

  const sessionEmail = session?.user?.email
  const sessionVerified = session?.user?.emailVerified === true
  const emailParam = searchParams.get('email')
  const signInEmail = emailParam && isValidEmailSyntax(emailParam) ? emailParam : null
  const email = signInEmail || sessionEmail || storedEmail
  const redirectAfter = searchParams.get('redirectAfter')
  const signInHref = buildAuthCrossLink('/login', {
    callbackUrl: redirectAfter && validateCallbackUrl(redirectAfter) ? redirectAfter : null,
    isInviteFlow: redirectAfter?.startsWith('/invite/') ?? false,
  })
  const isOtpComplete = otp.length === 6

  const sendCodeOnOpen = searchParams.get('sendCode') === 'true'
  const codeSentOnOpenTo = useRef<string | null>(null)

  /**
   * The address this visit is for: the one this page sent a code to as it opened, or the one signup
   * or sign-in did. Another tab can sign this browser in to a different account meanwhile.
   */
  function addressBeingVerified(): string {
    const codeSentTo = sendCodeOnOpen
      ? codeSentOnOpenTo.current
      : sessionStorage.getItem('verificationEmail')
    return normalizeEmail(codeSentTo ?? sessionEmail ?? '')
  }

  /**
   * Where a verified account goes next: the destination this visit was opened with, or the default
   * when the visit was for a different account. What signup or sign-in stored is cleared either
   * way, so nobody who signs in here later is sent to it.
   */
  function takeDestination(verifiedEmail: string): string {
    const destination =
      verifiedEmail === addressBeingVerified() ? resolveRedirectUrl(redirectAfter) : null
    sessionStorage.removeItem('verificationEmail')
    sessionStorage.removeItem(POST_AUTH_REDIRECT_STORAGE_KEY)
    return destination ?? DEFAULT_POST_AUTH_ROUTE
  }

  async function verifyCode() {
    if (!isOtpComplete || !email || status === 'verifying' || isResending) return

    setStatus('verifying')
    setErrorMessage('')

    try {
      const normalizedEmail = normalizeEmail(email)
      const response = await client.emailOtp.verifyEmail({
        email: normalizedEmail,
        otp,
      })

      const twoFactorChallenge = response?.error ? null : readTwoFactorChallenge(response?.data)
      if (twoFactorChallenge) {
        const destination = takeDestination(normalizedEmail)
        window.location.href = buildTwoFactorPagePath(destination, twoFactorChallenge)
        return
      }

      if (response?.error && (await isSessionVerified(addressBeingVerified()))) {
        setStatus('verified')
        window.location.href = takeDestination(addressBeingVerified())
        return
      }

      if (response && !response.error) {
        setStatus('verified')

        try {
          await refetchSession()
        } catch (e) {
          logger.warn('Failed to refetch session after verification', e)
        }

        const destination = takeDestination(normalizedEmail)

        setTimeout(() => {
          window.location.href = destination
        }, 1000)
      } else {
        logger.info('Setting invalid OTP state - API error response')
        /**
         * A refusal by policy — an organization requiring single sign-on, or an address the
         * deployment does not let in — is not a bad code, and telling the person to re-check their
         * code sends them round a loop they cannot exit.
         */
        const message =
          POLICY_REFUSAL_CODES.has(response?.error?.code) && response?.error?.message
            ? response.error.message
            : 'Invalid verification code. Please check and try again.'
        setStatus('error')
        setErrorMessage(message)
        logger.info('Error state after API error:', { errorMessage: message })
        setOtp('')
      }
    } catch (error: any) {
      let message = 'Verification failed. Please check your code and try again.'

      if (error.message?.includes('expired')) {
        message = 'The verification code has expired. Please request a new one.'
      } else if (error.message?.includes('invalid')) {
        logger.info('Setting invalid OTP state - caught error')
        message = 'Invalid verification code. Please check and try again.'
      } else if (error.message?.includes('attempts')) {
        message = 'Too many failed attempts. Please request a new code.'
      }

      setStatus('error')
      setErrorMessage(message)
      logger.info('Error state after caught error:', { errorMessage: message })

      setOtp('')
    }
  }

  function resendCode() {
    if (
      !email ||
      !hasEmailService ||
      !isEmailVerificationEnabled ||
      isResending ||
      status === 'verifying'
    )
      return

    setIsResending(true)
    setResendCountdown(RESEND_COOLDOWN_SECONDS)
    setErrorMessage('')

    const normalizedEmail = normalizeEmail(email)
    client.emailOtp
      .sendVerificationOtp({
        email: normalizedEmail,
        type: 'email-verification',
      })
      .then((response) => {
        if (response.error) {
          setErrorMessage('Failed to resend verification code. Please try again later.')
        }
      })
      .catch(() => {
        setErrorMessage('Failed to resend verification code. Please try again later.')
      })
      .finally(() => {
        setIsResending(false)
      })
  }

  /**
   * On a complete (6-char) code, clear any lingering message — including a
   * resend failure (which sets `errorMessage` while `status` stays `idle`) — and
   * exit the error state, matching the prior unconditional reset on a full OTP.
   */
  function handleOtpChange(value: string) {
    if (value.length === 6) {
      if (status === 'error') setStatus('idle')
      setErrorMessage('')
    }
    setOtp(value)
  }

  useEffect(() => {
    if (
      otp.length === 6 &&
      email &&
      status !== 'verifying' &&
      status !== 'verified' &&
      !isResending
    ) {
      const timeoutId = setTimeout(() => {
        verifyCode()
      }, 300)

      return () => clearTimeout(timeoutId)
    }
  }, [otp, email, status, isResending])

  /**
   * Signup and sign-in arrive with a code already on its way. A page that sends a signed-in,
   * unverified person here asks for one with `sendCode`, sent once per visit to the session's
   * own address: a signup address left in this tab's storage may belong to someone else. A sign-in
   * that is waiting names its address, which needs no code if this browser's session has since
   * verified it.
   */
  useEffect(() => {
    const codeEmail = signInEmail || sessionEmail
    if (!sendCodeOnOpen || isSessionPending || !codeEmail || codeSentOnOpenTo.current) return
    const isOwnEmail = normalizeEmail(codeEmail) === normalizeEmail(sessionEmail ?? '')
    if (isOwnEmail && sessionVerified) return
    codeSentOnOpenTo.current = codeEmail
    resendCode()
  }, [sendCodeOnOpen, isSessionPending, signInEmail, sessionEmail, sessionVerified])

  /** Nothing is left to verify, as when another tab finished first, so go on to the destination. */
  useEffect(() => {
    if (!isEmailVerificationEnabled || !sessionEmail || !sessionVerified) return
    if (status === 'verifying' || status === 'verified') return
    const verifiedEmail = normalizeEmail(sessionEmail)
    if (verifiedEmail !== addressBeingVerified()) return
    setStatus('verified')
    window.location.href = takeDestination(verifiedEmail)
  }, [isEmailVerificationEnabled, sessionEmail, sessionVerified, status, searchParams])

  useEffect(() => {
    if (resendCountdown <= 0) return
    const timer = setTimeout(() => setResendCountdown((seconds) => seconds - 1), 1000)
    return () => clearTimeout(timer)
  }, [resendCountdown])

  useEffect(() => {
    if (isEmailVerificationEnabled) return

    setStatus('verified')

    const destination = resolveRedirectUrl(searchParams.get('redirectAfter'))
    // Single-use: consume the stored destination here too, or it survives this
    // flow and reapplies to a later sign-in in the same tab.
    sessionStorage.removeItem(POST_AUTH_REDIRECT_STORAGE_KEY)

    const handleRedirect = async () => {
      try {
        await refetchSession()
      } catch (error) {
        logger.warn('Failed to refetch session during verification skip:', error)
      }

      /** A document navigation, like signup's, so the workspace shell initializes its own theme store. */
      window.location.href = destination ?? DEFAULT_POST_AUTH_ROUTE
    }

    handleRedirect()
  }, [isEmailVerificationEnabled, searchParams])

  const hasAccount = sendCodeOnOpen && !signInEmail && Boolean(sessionEmail)
  /** Skipping keeps the destination only for the account this visit sent its code to. */
  const skipTo =
    hasAccount && searchParams.get('skippable') === 'true'
      ? redirectAfter &&
        validateCallbackUrl(redirectAfter) &&
        addressBeingVerified() === normalizeEmail(sessionEmail ?? '')
        ? redirectAfter
        : DEFAULT_POST_AUTH_ROUTE
      : null

  return {
    otp,
    email,
    isSignInWaiting: Boolean(signInEmail),
    signInHref,
    status,
    isResending,
    resendCountdown,
    errorMessage,
    isOtpComplete,
    hasEmailService,
    isProduction,
    isEmailVerificationEnabled,
    hasAccount,
    skipTo,
    verifyCode,
    resendCode,
    handleOtpChange,
  }
}
