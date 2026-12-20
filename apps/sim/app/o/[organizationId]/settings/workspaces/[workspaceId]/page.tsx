import { Suspense } from 'react'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { organizationRoutes } from '@/lib/navigation/paths'
import { authorizeOrganizationSettingsSection } from '@/lib/settings/application/organization-section-access'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'
import OrganizationWorkspaceLoading from '@/app/o/[organizationId]/settings/workspaces/[workspaceId]/loading'
import { WorkspacePeople } from '@/app/o/[organizationId]/settings/workspaces/[workspaceId]/workspace-people'

export const metadata: Metadata = { title: 'Workspace' }

interface OrganizationWorkspacePageProps {
  params: Promise<{ organizationId: string; workspaceId: string }>
}

export default async function OrganizationWorkspacePage({
  params,
}: OrganizationWorkspacePageProps) {
  const { organizationId, workspaceId } = await params
  const session = await getSession()
  if (!session?.user) {
    redirect(
      buildAuthCrossLink('/login', {
        callbackUrl: organizationRoutes(organizationId).workspacePeople(workspaceId),
        isInviteFlow: false,
      })
    )
  }
  if (
    !(await authorizeOrganizationSettingsSection({
      organizationId,
      userId: session.user.id,
      section: 'workspaces',
    }))
  )
    notFound()

  return (
    <Suspense fallback={<OrganizationWorkspaceLoading />}>
      <WorkspacePeople workspaceId={workspaceId} />
    </Suspense>
  )
}
