import { AuthLinkButton, AuthStatusContent } from '@sim/auth-ui'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { isHosted } from '@/lib/core/config/env-flags'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { getSharedSlackSearchAppConfiguration } from '@/lib/slack-search/shared-app-env'
import { AuthShell } from '@/app/(auth)/components'

export const metadata: Metadata = {
  title: 'Sim Search in Slack',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

interface SlackInstallPageProps {
  params: Promise<{ teamId: string }>
}

export default async function SlackInstallPage({ params }: SlackInstallPageProps) {
  const { teamId } = await params
  const app = isHosted ? getSharedSlackSearchAppConfiguration() : null
  if (!/^T[A-Z0-9]{1,199}$/.test(teamId) || !app) notFound()
  const slackUrl = new URL('https://slack.com/app_redirect')
  slackUrl.search = new URLSearchParams({ app: app.id, team: teamId }).toString()
  return (
    <AuthShell>
      <AuthStatusContent
        title='Sim Search in Slack'
        description='To start searching, an admin can connect this workspace later from Settings → Sim Search in Slack in their Sim organization.'
      >
        <AuthLinkButton variant='primary' href={slackUrl.href}>
          Open Slack
        </AuthLinkButton>
        <AuthLinkButton href={APP_ENTRY_PATH}>Open Sim</AuthLinkButton>
      </AuthStatusContent>
    </AuthShell>
  )
}
