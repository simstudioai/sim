import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { organizationRoutes } from '@/lib/navigation/paths'
import { authorizeOrganizationSettingsSection } from '@/lib/settings/application/organization-section-access'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'
import { OrganizationMemberDetail } from '@/app/o/[organizationId]/settings/members/[userId]/member-detail'

export const metadata: Metadata = { title: 'Member' }

interface OrganizationMemberPageProps {
  params: Promise<{ organizationId: string; userId: string }>
}

export default async function OrganizationMemberPage({ params }: OrganizationMemberPageProps) {
  const { organizationId, userId } = await params
  const session = await getSession()
  if (!session?.user) {
    redirect(
      buildAuthCrossLink('/login', {
        callbackUrl: organizationRoutes(organizationId).member(userId),
        isInviteFlow: false,
      })
    )
  }
  if (
    !(await authorizeOrganizationSettingsSection({
      organizationId,
      userId: session.user.id,
      section: 'members',
    }))
  )
    notFound()

  return <OrganizationMemberDetail userId={userId} />
}
