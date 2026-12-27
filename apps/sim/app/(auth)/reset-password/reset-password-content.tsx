'use client'

import { useState } from 'react'
import { AuthLinkButton, AuthStatusContent } from '@sim/auth-ui'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { useRouter, useSearchParams } from 'next/navigation'
import { requestJson } from '@/lib/api/client/request'
import { resetPasswordContract } from '@/lib/api/contracts'
import { AuthHeader, AuthNavPrompt } from '@/app/(auth)/components'
import { SetNewPasswordForm } from '@/app/(auth)/reset-password/reset-password-form'

const logger = createLogger('ResetPasswordPage')

export default function ResetPasswordPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const token = searchParams.get('token')

  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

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
      setError(getErrorMessage(error, "Couldn't reset password."))
      setIsSubmitting(false)
    }
  }

  if (!token) {
    return (
      <AuthStatusContent
        title='Reset link invalid'
        description='This reset link is incomplete. Request a new one from sign in.'
      >
        <AuthLinkButton href='/login' variant='primary'>
          Back to sign in
        </AuthLinkButton>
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
