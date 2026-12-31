'use client'

import { useState } from 'react'
import { AuthLinkButton, AuthStatusContent } from '@sim/auth-ui'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { useRouter, useSearchParams } from 'next/navigation'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import { resetPasswordContract } from '@/lib/api/contracts'
import { AuthHeader, AuthNavPrompt } from '@/app/(auth)/components'
import { SetNewPasswordForm } from '@/app/(auth)/reset-password/reset-password-form'

const logger = createLogger('ResetPasswordPage')

/**
 * A used or expired reset token: the emailed link redirects here with Better Auth's
 * `?error=INVALID_TOKEN` when it already fails, and the reset route answers with the same code.
 */
const INVALID_TOKEN_CODE = 'INVALID_TOKEN'

/** Opens sign-in on its forgot-password view. */
const REQUEST_NEW_LINK_HREF = '/login?forgot=true'

export default function ResetPasswordPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const token = searchParams.get('token')

  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tokenRefused, setTokenRefused] = useState(
    () => searchParams.get('error') === INVALID_TOKEN_CODE
  )

  const handleResetPassword = async (password: string) => {
    if (!token) return
    try {
      setIsSubmitting(true)
      setError(null)

      await requestJson(resetPasswordContract, {
        body: {
          token,
          newPassword: password,
        },
      })

      // Sign-in shows the success line; the button stays busy until it loads.
      router.push('/login?resetSuccess=true')
    } catch (error) {
      logger.error('Error resetting password:', { error })
      if (isApiClientError(error) && error.code === INVALID_TOKEN_CODE) {
        setTokenRefused(true)
        return
      }
      setError(getErrorMessage(error, "Couldn't reset password."))
      setIsSubmitting(false)
    }
  }

  if (!token || tokenRefused) {
    return (
      <AuthStatusContent
        title={tokenRefused ? 'Reset link expired' : 'Invalid reset link'}
        description={
          tokenRefused
            ? 'This reset link is invalid or has expired. Request a new one.'
            : 'This reset link is incomplete. Request a new one.'
        }
      >
        <AuthLinkButton href={REQUEST_NEW_LINK_HREF} variant='primary'>
          Request a new link
        </AuthLinkButton>
        <AuthLinkButton href='/login'>Back to sign in</AuthLinkButton>
      </AuthStatusContent>
    )
  }

  return (
    <div className='au:space-y-[var(--auth-group-gap)]'>
      <AuthHeader title='Reset your password' />

      <SetNewPasswordForm
        onSubmit={handleResetPassword}
        isSubmitting={isSubmitting}
        error={error}
      />

      <AuthNavPrompt href='/login' linkLabel='Back to sign in' />
    </div>
  )
}
