'use client'

import { useState } from 'react'
import { AuthField } from '@sim/emcn-auth/field'
import { AuthHeader } from '@sim/emcn-auth/heading'
import { AuthEmailInput } from '@sim/emcn-auth/input'
import { AuthStack } from '@sim/emcn-auth/stack'
import { getErrorMessage } from '@sim/utils/errors'
import { normalizeEmail } from '@sim/utils/string'
import { useRouter } from 'next/navigation'
import { validateEmailField } from '@/lib/messaging/email/validation'
import { AuthShell } from '@/app/(auth)/components/auth-shell'
import { AuthSubmitButton } from '@/app/(auth)/components/auth-submit-button'

interface SsoEligibilityGateProps {
  title: string
  description: string
  /** Whether this address may continue to single sign-on; a rejection shows its message. */
  check: (email: string) => Promise<boolean>
  /** Shown on the field when `check` answers no. */
  deniedMessage: string
  /** Where `/sso` returns the visitor once they have signed in. */
  callbackUrl: string
}

/**
 * The gate in front of a resource that requires single sign-on: confirm the email may continue,
 * then hand off to `/sso` with the resource as the callback. After sign-in the resource's own gate
 * authorizes through the Sim session.
 */
export function SsoEligibilityGate({
  title,
  description,
  check,
  deniedMessage,
  callbackUrl,
}: SsoEligibilityGateProps) {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [errors, setErrors] = useState<string[]>([])
  const [isLoading, setIsLoading] = useState(false)

  const submit = async () => {
    if (isLoading) return
    const fieldErrors = validateEmailField(email)
    setErrors(fieldErrors)
    if (fieldErrors.length > 0) return
    const normalized = normalizeEmail(email)
    setIsLoading(true)
    try {
      if (!(await check(normalized))) {
        setErrors([deniedMessage])
        setIsLoading(false)
        return
      }
      const query = new URLSearchParams({ email: normalized, callbackUrl })
      router.push(`/sso?${query}`)
    } catch (error) {
      setErrors([getErrorMessage(error, 'Failed to check this email. Try again.')])
      setIsLoading(false)
    }
  }

  return (
    <AuthShell>
      <AuthStack>
        <AuthHeader title={title} description={description} />
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
          className='au:flex au:flex-col au:gap-[var(--auth-group-gap)]'
        >
          <AuthField
            htmlFor='email'
            label='Work email'
            errors={errors.length > 0 ? errors : undefined}
          >
            <AuthEmailInput
              id='email'
              name='email'
              required
              type='email'
              placeholder='Enter your work email'
              value={email}
              onChange={(event) => {
                setEmail(event.target.value)
                setErrors([])
              }}
              disabled={isLoading}
              error={errors.length > 0}
            />
          </AuthField>
          <AuthSubmitButton
            disabled={!email.trim()}
            loading={isLoading}
            loadingLabel='Redirecting to SSO…'
          >
            Continue with SSO
          </AuthSubmitButton>
        </form>
      </AuthStack>
    </AuthShell>
  )
}
