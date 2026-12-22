import { notFound, redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { organizationRoutes } from '@/lib/navigation/paths'
import { getOrganizationSurfaceContext } from '@/lib/organizations/surface'
import { canBrowsePeople } from '@/lib/people/feature-flag'
import { isSimLinksEnabled } from '@/lib/sim-links/feature-flag'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'
import { canUseOrganizationHome } from '@/app/o/[organizationId]/home/home-redirect'

export default async function OrganizationPage({
  params,
}: {
  params: Promise<{ organizationId: string }>
}) {
  const { organizationId } = await params
  const routes = organizationRoutes(organizationId)
  const session = await getSession()
  if (!session?.user?.id) {
    redirect(buildAuthCrossLink('/login', { callbackUrl: routes.root, isInviteFlow: false }))
  }
  const context = await getOrganizationSurfaceContext(organizationId, session.user.id)
  if (!context) notFound()
  if (canUseOrganizationHome(context)) redirect(routes.home)
  if (context.meetingsAvailable) redirect(routes.meetings)
  if (await canBrowsePeople(organizationId, session.user.id, context.viewer.role))
    redirect(routes.people)
  redirect((await isSimLinksEnabled(organizationId)) ? routes.simLinks : routes.settings)
}
