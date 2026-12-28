import { Suspense } from 'react'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { organizationRoutes } from '@/lib/navigation/paths'
import { authorizeOrganizationSettingsSection } from '@/lib/settings/application/organization-section-access'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { CustomSourceSettings } from '@/ee/sim-search/components/custom-sources/source-settings'

export const metadata: Metadata = { title: 'Custom MCP server' }

interface CustomSourcePageProps {
  params: Promise<{ organizationId: string; sourceId: string }>
}

export default async function CustomSourcePage({ params }: CustomSourcePageProps) {
  const { organizationId, sourceId } = await params
  const session = await getSession()
  if (!session?.user)
    redirect(
      buildAuthCrossLink('/login', {
        callbackUrl: organizationRoutes(organizationId).customSource(sourceId),
        isInviteFlow: false,
      })
    )
  if (
    !(await authorizeOrganizationSettingsSection({
      organizationId,
      userId: session.user.id,
      section: 'integrations',
    }))
  )
    notFound()
  return (
    <Suspense fallback={<SettingsEmptyState variant='inline'>Loading source</SettingsEmptyState>}>
      <CustomSourceSettings sourceId={sourceId} />
    </Suspense>
  )
}
