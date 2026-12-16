'use client'

import { Suspense, useState } from 'react'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { useRouter, useSearchParams } from 'next/navigation'
import { requestJson } from '@/lib/api/client/request'
import { resetPasswordContract } from '@/lib/api/contracts'
import { AuthHeader, AuthNavPrompt } from '@/app/(auth)/components'
import { SetNewPasswordForm } from '@/app/(auth)/reset-password/reset-password-form'

const logger = createLogger('ResetPasswordPage')

function ResetPasswordContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const token = searchParams.get('token')

  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const tokenError = !token ? 'This reset link is invalid. Request a new one.' : null

  /** Sign-in shows the success message, so the page goes there as soon as the reset lands. */
  const handleResetPassword = async (password: string) => {
    if (!token) return
    setIsSubmitting(true)
    setError(null)
    try {
      await requestJson(resetPasswordContract, { body: { token, newPassword: password } })
      router.push('/login?resetSuccess=true')
    } catch (caught) {
      logger.error('Error resetting password:', { error: caught })
      setError(getErrorMessage(caught, 'Failed to reset password'))
      setIsSubmitting(false)
    }
  }

  return (
    <div className='au:flex au:flex-col au:gap-[var(--auth-group-gap)]'>
      <AuthHeader title='Reset your password' />

      <SetNewPasswordForm
        token={token}
        onSubmit={handleResetPassword}
        isSubmitting={isSubmitting}
        error={tokenError ?? error}
      />

      <AuthNavPrompt href='/login' linkLabel='Back to sign in' />
    </div>
  )
}

export default function ResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <div className='au:flex au:min-h-[320px] au:items-center au:justify-center'>Loading...</div>
      }
    >
      <ResetPasswordContent />
    </Suspense>
  )
}
