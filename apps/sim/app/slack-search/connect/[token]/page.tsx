import { AuthLinkButton } from '@sim/auth-ui'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'
import { AuthShell } from '@/app/(auth)/components'
import { SlackSearchOnboarding } from '@/ee/slack-search/components/slack-search-onboarding'
import { slackSearchOnboardingPath } from '@/ee/slack-search/lib/onboarding'

export const metadata: Metadata = {
  title: 'Get started with Sim in Slack',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

interface SlackSearchOnboardingPageProps {
  params: Promise<{ token: string }>
}

export default async function SlackSearchOnboardingPage({
  params,
}: SlackSearchOnboardingPageProps) {
  const { token } = await params
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token))
    notFound()
  const session = await getSession()
  const callbackUrl = slackSearchOnboardingPath(token)
  return (
    <AuthShell>
      {session?.user?.id ? (
        <SlackSearchOnboarding token={token} userId={session.user.id} />
      ) : (
        <div className='au:flex au:flex-col au:gap-5'>
          <h1 className='au:text-2xl'>Get started with Sim in Slack</h1>
          <p className='au:text-[var(--auth-secondary)] au:text-body'>
            Sign in or create an account using your Slack email. After setup, you can retry your
            question in the same Slack thread.
          </p>
          <div className='au:flex au:gap-2'>
            <AuthLinkButton
              variant='primary'
              href={buildAuthCrossLink('/signup', { callbackUrl, isInviteFlow: false })}
            >
              Create account
            </AuthLinkButton>
            <AuthLinkButton
              href={buildAuthCrossLink('/login', { callbackUrl, isInviteFlow: false })}
            >
              Sign in
            </AuthLinkButton>
          </div>
          <p className='au:text-[var(--auth-secondary)] au:text-body'>
            Your organization's invitation and SSO requirements still apply.
          </p>
        </div>
      )}
    </AuthShell>
  )
}
