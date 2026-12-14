import type { ReactNode } from 'react'
import { notFound, redirect } from 'next/navigation'
import { SettingsNavigationProvider } from '@/components/settings/settings-navigation-provider'
import { getSession } from '@/lib/auth'
import { FeatureFlagsProvider } from '@/lib/core/config/feature-flags-context'
import { organizationRoutes } from '@/lib/navigation/paths'
import { OrganizationProvider } from '@/lib/organizations/provider'
import { getOrganizationSurfaceContext } from '@/lib/organizations/surface'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'

/** None of what these turn on appears on the meetings pages. */
const NO_FLAGS = {
  dashboards: false,
  'workflow-tests': false,
  'mothership-model-selector': false,
  'mothership-plan-mode': false,
} as const

interface MeetingsLayoutProps {
  children: ReactNode
  params: Promise<{ organizationId: string }>
}

/**
 * The organization's meetings, outside the product shell: a member's own view of the organization
 * these pages read through, and the providers their chat needs.
 */
export default async function MeetingsLayout({ children, params }: MeetingsLayoutProps) {
  const { organizationId } = await params
  const session = await getSession()
  if (!session?.user)
    redirect(
      buildAuthCrossLink('/login', {
        callbackUrl: organizationRoutes(organizationId).meetings,
        isInviteFlow: false,
      })
    )
  const context = await getOrganizationSurfaceContext(organizationId, session.user.id)
  if (!context) notFound()
  return (
    <OrganizationProvider context={context}>
      <SettingsNavigationProvider>
        <FeatureFlagsProvider flags={NO_FLAGS}>{children}</FeatureFlagsProvider>
      </SettingsNavigationProvider>
    </OrganizationProvider>
  )
}
