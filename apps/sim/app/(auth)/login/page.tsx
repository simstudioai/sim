import { Suspense } from 'react'
import type { Metadata } from 'next'
import { isEmailPasswordAuthEnabled, isSsoEnabled } from '@/lib/core/config/env-flags'
import { hasEmailService } from '@/lib/messaging/email/mailer'
import { getOAuthProviderStatus } from '@/app/(auth)/components/oauth-provider-checker'
import LoginLoading from '@/app/(auth)/login/loading'
import LoginForm from '@/app/(auth)/login/login-form'

export const metadata: Metadata = {
  title: 'Log In',
  referrer: 'no-referrer',
}

export const dynamic = 'force-dynamic'

export default async function LoginPage() {
  const { githubAvailable, googleAvailable, microsoftAvailable } = await getOAuthProviderStatus()

  return (
    <Suspense fallback={<LoginLoading />}>
      <LoginForm
        githubAvailable={githubAvailable}
        googleAvailable={googleAvailable}
        microsoftAvailable={microsoftAvailable}
        emailPasswordEnabled={isEmailPasswordAuthEnabled}
        ssoEnabled={isSsoEnabled}
        passwordResetAvailable={hasEmailService()}
      />
    </Suspense>
  )
}
