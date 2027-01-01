import { createLogger } from '@sim/logger'
import { dehydrate, HydrationBoundary } from '@tanstack/react-query'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { LoadFailureNotices } from '@/components/resource-states'
import { SettingsNavigationProvider } from '@/components/settings/settings-navigation-provider'
import { getSession } from '@/lib/auth'
import { getActiveOrganizationId } from '@/lib/auth/session-response'
import { isChangelogEnabled } from '@/lib/changelog/feature-flag'
import { isDashboardsEnabled } from '@/lib/dashboards/feature-flag'
import { isPlanModeEnabled } from '@/lib/mothership/feature-flags'
import { organizationRoutes } from '@/lib/navigation/paths'
import { getOrganizationSurfaceContext } from '@/lib/organizations/surface'
import { canBrowsePeople } from '@/lib/people/feature-flag'
import { isProjectsEnabled } from '@/lib/projects/rollout.server'
import { resolveSimLinkOrganization } from '@/lib/sim-links/application/organization'
import { isSimLinksEnabled } from '@/lib/sim-links/feature-flag'
import { isWorkflowTestsEnabled } from '@/lib/workflow-tests/feature-flag'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'
import { getQueryClient } from '@/app/_shell/providers/get-query-client'
import { OrganizationAccessDenied } from '@/app/o/[organizationId]/components/organization-access-denied'
import { OrganizationSidebar } from '@/app/o/[organizationId]/components/organization-sidebar'
import { SimLinkOrganizationProvider } from '@/app/o/[organizationId]/links/sim-link-organization-provider'
import { prefetchOrganizationSidebar } from '@/app/o/[organizationId]/prefetch'
import { OrganizationProvider } from '@/app/o/[organizationId]/providers/organization-provider'
import { ImpersonationBanner } from '@/app/workspace/[workspaceId]/components/impersonation-banner'
import { SessionExpired } from '@/app/workspace/[workspaceId]/components/session-expired'
import {
  WorkspaceChrome,
  WorkspaceViewport,
} from '@/app/workspace/[workspaceId]/components/workspace-chrome'
import { FeatureFlagsProvider } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'
import { GlobalCommandsProvider } from '@/app/workspace/[workspaceId]/providers/global-commands-provider'
import {
  parseSidebarSectionsCookie,
  SIDEBAR_SECTIONS_COOKIE,
} from '@/stores/sidebar-sections/cookie'

const logger = createLogger('OrganizationLayout')

/**
 * The organization surface: the viewer's own view of one organization, outside
 * any workspace. Requires membership; non-members get an explicit denial. Each
 * feature (Home with its Agent, Assistant and Search modes, Meetings, People,
 * Links) appears only where it is on, so an organization with none of them is its
 * workspaces and settings.
 */
export default async function OrganizationLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ organizationId: string }>
}) {
  const { organizationId } = await params
  const session = await getSession()
  if (!session?.user) {
    redirect(
      buildAuthCrossLink('/login', {
        callbackUrl: organizationRoutes(organizationId).root,
        isInviteFlow: false,
      })
    )
  }

  const queryClient = getQueryClient()
  const [context, cookieStore] = await Promise.all([
    getOrganizationSurfaceContext(organizationId, session.user.id),
    cookies(),
  ])
  if (!context) {
    return <OrganizationAccessDenied />
  }
  const [
    ,
    dashboardsEnabled,
    planEnabled,
    workflowTestsEnabled,
    changelogEnabled,
    projectsEnabled,
    simLinksEnabled,
    peopleEnabled,
    simLinkOrganizationId,
  ] = await Promise.all([
    prefetchOrganizationSidebar(
      queryClient,
      organizationId,
      { kind: 'session', userId: session.user.id, sessionId: session.session.id },
      getActiveOrganizationId(session)
    ),
    isDashboardsEnabled(organizationId),
    isPlanModeEnabled(session.user.id).catch(() => {
      logger.warn('Could not resolve Plan mode access')
      return false
    }),
    isWorkflowTestsEnabled(organizationId),
    isChangelogEnabled(organizationId),
    isProjectsEnabled(),
    isSimLinksEnabled(organizationId),
    canBrowsePeople(organizationId, session.user.id, context.viewer.role),
    resolveSimLinkOrganization({
      kind: 'session',
      userId: session.user.id,
      sessionId: session.session.id,
    }),
  ])
  const initialSidebarCollapsed = cookieStore.get('sidebar_collapsed')?.value === '1'
  const initialSidebarSections = parseSidebarSectionsCookie(
    cookieStore.get(SIDEBAR_SECTIONS_COOKIE)?.value
  )

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <FeatureFlagsProvider
        flags={{
          dashboards: dashboardsEnabled,
          'workflow-tests': workflowTestsEnabled,
          changelog: changelogEnabled,
          'mothership-plan-mode': planEnabled,
          'mothership-memory-spaces': planEnabled,
          projects: projectsEnabled,
          people: peopleEnabled,
        }}
      >
        <OrganizationProvider context={context}>
          <SimLinkOrganizationProvider organizationId={simLinkOrganizationId}>
            <GlobalCommandsProvider>
              <WorkspaceViewport>
                <ImpersonationBanner />
                <SessionExpired />
                <SettingsNavigationProvider>
                  <LoadFailureNotices>
                    <WorkspaceChrome
                      sidebar={
                        <OrganizationSidebar
                          simLinksEnabled={simLinksEnabled}
                          peopleEnabled={peopleEnabled}
                          meetingsEnabled={context.meetingsAvailable}
                        />
                      }
                      initialSidebarCollapsed={initialSidebarCollapsed}
                      initialSidebarSections={initialSidebarSections}
                    >
                      {children}
                    </WorkspaceChrome>
                  </LoadFailureNotices>
                </SettingsNavigationProvider>
              </WorkspaceViewport>
            </GlobalCommandsProvider>
          </SimLinkOrganizationProvider>
        </OrganizationProvider>
      </FeatureFlagsProvider>
    </HydrationBoundary>
  )
}
