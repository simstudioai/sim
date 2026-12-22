'use client'

import { AuthCodeEntry } from '@sim/auth-ui'
import { POST_AUTH_REDIRECT_STORAGE_KEY } from '@/app/(auth)/auth-redirect'
import { AuthHeader, AuthNavPrompt } from '@/app/(auth)/components'
import { useVerification } from '@/app/(auth)/verify/use-verification'

interface VerifyContentProps {
  hasEmailService: boolean
  isProduction: boolean
  isEmailVerificationEnabled: boolean
}

export function VerifyContent({
  hasEmailService,
  isProduction,
  isEmailVerificationEnabled,
}: VerifyContentProps) {
  const {
    otp,
    email,
    isSignInWaiting,
    signInHref,
    status,
    isResending,
    resendCountdown,
    errorMessage,
    hasAccount,
    skipTo,
    verifyCode,
    resendCode,
    handleOtpChange,
  } = useVerification({ hasEmailService, isProduction, isEmailVerificationEnabled })

  const isVerified = status === 'verified'

  return (
    <div className='au:space-y-[var(--auth-group-gap)]'>
      <AuthHeader
        title={isVerified ? 'Email verified' : 'Verify your email'}
        description={
          isVerified
            ? 'Redirecting...'
            : !isEmailVerificationEnabled
              ? 'Email verification is disabled. Redirecting...'
              : hasEmailService
                ? isSignInWaiting
                  ? `If ${email} can sign in here, we sent it a verification code.`
                  : `We sent a verification code to ${email || 'your email'}`
                : !isProduction
                  ? 'Email delivery is not configured on this development deployment.'
                  : 'Email verification is enabled, but no email service is configured.'
        }
      />

      {!isVerified && isEmailVerificationEnabled && (
        <div className='au:space-y-[var(--auth-group-gap)]'>
          <AuthCodeEntry
            value={otp}
            onChange={handleOtpChange}
            onVerify={() => {
              void verifyCode()
            }}
            onResend={hasEmailService ? resendCode : undefined}
            verifying={status === 'verifying'}
            resending={isResending}
            countdown={resendCountdown}
            error={errorMessage}
            help={
              !hasEmailService
                ? undefined
                : isSignInWaiting
                  ? 'Check your spam folder, or ask your administrator whether this address can sign in.'
                  : hasAccount
                    ? 'Check your spam folder.'
                    : 'Check your spam folder, or sign up with a different email address.'
            }
          />

          {skipTo && (
            <AuthNavPrompt
              href={skipTo}
              linkLabel='Skip for now'
              onNavigate={() => {
                sessionStorage.removeItem('verificationEmail')
                sessionStorage.removeItem(POST_AUTH_REDIRECT_STORAGE_KEY)
              }}
            />
          )}

          {!hasAccount && (
            <AuthNavPrompt
              href={isSignInWaiting ? signInHref : '/signup'}
              linkLabel={isSignInWaiting ? 'Back to sign in' : 'Back to sign up'}
              onNavigate={() => {
                if (typeof window !== 'undefined') {
                  sessionStorage.removeItem('verificationEmail')
                  sessionStorage.removeItem(POST_AUTH_REDIRECT_STORAGE_KEY)
                }
              }}
            />
          )}
        </div>
      )}
    </div>
  )
}
