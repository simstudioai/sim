import { Suspense } from 'react'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { organizationRoutes } from '@/lib/navigation/paths'
import { isPeopleEnabled } from '@/lib/people/feature-flag'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'
import SyncIssuesLoading from '@/app/o/[organizationId]/people/sync-issues/loading'
import { SyncIssues } from '@/app/o/[organizationId]/people/sync-issues/sync-issues'

export const metadata: Metadata = { title: 'Sync issues' }

interface SyncIssuesPageProps {
  params: Promise<{ organizationId: string }>
}

export default async function SyncIssuesPage({ params }: SyncIssuesPageProps) {
  const { organizationId } = await params
  const session = await getSession()
  if (!session?.user)
    redirect(
      buildAuthCrossLink('/login', {
        callbackUrl: organizationRoutes(organizationId).peopleSyncIssues,
        isInviteFlow: false,
      })
    )
  if (!(await isPeopleEnabled(organizationId))) notFound()
  return (
    <Suspense fallback={<SyncIssuesLoading />}>
      <SyncIssues organizationId={organizationId} />
    </Suspense>
  )
}
