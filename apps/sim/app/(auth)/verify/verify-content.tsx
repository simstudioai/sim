'use client'

import { Suspense } from 'react'
import { AuthCodeEntry } from '@sim/emcn-auth/code-entry'
import { POST_AUTH_REDIRECT_STORAGE_KEY } from '@/app/(auth)/auth-redirect'
import { AuthHeader, AuthNavPrompt } from '@/app/(auth)/components'
import VerifyLoading from '@/app/(auth)/verify/loading'
import { useVerification } from '@/app/(auth)/verify/use-verification'

interface VerifyContentProps {
  hasEmailService: boolean
  isProduction: boolean
  isEmailVerificationEnabled: boolean
}

function VerificationForm({
  hasEmailService,
  isProduction,
  isEmailVerificationEnabled,
}: {
  hasEmailService: boolean
  isProduction: boolean
  isEmailVerificationEnabled: boolean
}) {
  const {
    otp,
    email,
    status,
    isResending,
    resendCountdown,
    errorMessage,
    verifyCode,
    resendCode,
    handleOtpChange,
  } = useVerification({ hasEmailService, isProduction, isEmailVerificationEnabled })

  const isVerified = status === 'verified'

  return (
    <div className='au:flex au:flex-col au:gap-[var(--auth-group-gap)]'>
      <AuthHeader
        title={isVerified ? 'Email verified' : 'Verify your email'}
        description={
          isVerified
            ? 'Redirecting...'
            : !isEmailVerificationEnabled
              ? 'Email verification is disabled. Redirecting...'
              : hasEmailService
                ? `We sent a verification code to ${email || 'your email'}`
                : !isProduction
                  ? 'Email delivery is not configured on this development deployment.'
                  : 'Email verification is enabled, but no email service is configured.'
        }
      />

      {!isVerified && isEmailVerificationEnabled && (
        <div className='au:flex au:flex-col au:gap-[var(--auth-group-gap)]'>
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
              hasEmailService
                ? 'Check your spam folder, or sign up with a different email address.'
                : undefined
            }
          />

          <AuthNavPrompt
            href='/signup'
            linkLabel='Back to sign up'
            onNavigate={() => {
              if (typeof window !== 'undefined') {
                sessionStorage.removeItem('verificationEmail')
                sessionStorage.removeItem(POST_AUTH_REDIRECT_STORAGE_KEY)
              }
            }}
          />
        </div>
      )}
    </div>
  )
}

export function VerifyContent({
  hasEmailService,
  isProduction,
  isEmailVerificationEnabled,
}: VerifyContentProps) {
  return (
    <Suspense fallback={<VerifyLoading />}>
      <VerificationForm
        hasEmailService={hasEmailService}
        isProduction={isProduction}
        isEmailVerificationEnabled={isEmailVerificationEnabled}
      />
    </Suspense>
  )
}
