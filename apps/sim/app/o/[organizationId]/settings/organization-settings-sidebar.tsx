'use client'

import { useQueryClient } from '@tanstack/react-query'
import { usePathname } from 'next/navigation'
import { ORGANIZATION_SETTINGS_GROUPS } from '@/components/settings/navigation'
import { SettingsSidebar } from '@/components/settings/settings-sidebar'
import { isApiClientError } from '@/lib/api/client/errors'
import { useSession } from '@/lib/auth/client'
import { isEnterprise } from '@/lib/billing/plan-helpers'
import {
  hasPaidSubscriptionStatus,
  hasUsableSubscriptionAccess,
} from '@/lib/billing/subscriptions/utils'
import { hasDesktopSettings } from '@/lib/desktop'
import { organizationRoutes, WORKSPACES_PATH } from '@/lib/navigation/paths'
import { canUseOrganizationHome } from '@/app/o/[organizationId]/home/home-redirect'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import {
  organizationSurfaceSettingsNavigation,
  resolveOrganizationSurfaceSection,
} from '@/app/o/[organizationId]/settings/navigation'
import { warmOrganizationSettingsSectionQuery } from '@/app/o/[organizationId]/settings/settings-query-warmers'
import { useFeatureFlag } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'
import { useOrganizationBillingSummary } from '@/hooks/queries/organization-billing-summary'
import { useHydrated } from '@/hooks/use-hydrated'

interface OrganizationSettingsSidebarProps {
  isCollapsed: boolean
  showCollapsedTooltips: boolean
}

export function OrganizationSettingsSidebar(props: OrganizationSettingsSidebarProps) {
  const organizationContext = useOrganizationContext()
  const {
    organization,
    viewer,
    connectedAccountsAvailable,
    meetingsAvailable,
    gleanImportAvailable,
    searchAccess,
    settingsFeatures,
  } = organizationContext
  const knowledgeGraphs = useFeatureFlag('mothership-memory-spaces')
  const pathname = usePathname()
  const hydrated = useHydrated()
  const { data: session } = useSession()
  const queryClient = useQueryClient()
  const refreshPlan = viewer.isAdmin && settingsFeatures.hosted && settingsFeatures.billingEnabled
  const { data: summary, error } = useOrganizationBillingSummary(organization.id, {
    enabled: refreshPlan,
  })
  const accessDenied =
    refreshPlan && isApiClientError(error) && [401, 403, 404].includes(error.status)
  const isAdmin = viewer.isAdmin && !accessDenied
  /** Server features paint immediately; the shared summary keeps portal changes current on focus. */
  const features = {
    ...settingsFeatures,
    hasEnterprisePlan:
      refreshPlan && summary
        ? summary.data.subscriptionState === 'active' &&
          isEnterprise(summary.data.subscriptionPlan) &&
          hasUsableSubscriptionAccess(summary.data.subscriptionStatus, summary.data.billingBlocked)
        : settingsFeatures.hasEnterprisePlan,
    /**
     * Refreshed from the same summary, or the item the plan gate just hid would reappear only on
     * reload. Governance keeps its own rule — an entitled status, block state ignored — because a
     * failing payment does not stop the organization's permission groups from applying.
     */
    governanceActive:
      refreshPlan && summary
        ? isEnterprise(summary.data.subscriptionPlan) &&
          hasPaidSubscriptionStatus(summary.data.subscriptionStatus)
        : settingsFeatures.governanceActive,
  }

  const routes = organizationRoutes(organization.id)

  return (
    <SettingsSidebar
      {...props}
      plane='organization'
      activeSection={resolveOrganizationSurfaceSection(pathname ?? '')?.section ?? 'general'}
      groups={ORGANIZATION_SETTINGS_GROUPS}
      items={organizationSurfaceSettingsNavigation(
        isAdmin,
        features,
        {
          connectedAccounts: connectedAccountsAvailable,
          search: searchAccess.memberScoped,
          meetings: meetingsAvailable,
          gleanImport: gleanImportAvailable,
          knowledgeGraphs,
          desktopSettings: hydrated && hasDesktopSettings(),
        },
        session?.user?.role === 'admin'
      )}
      hrefForSection={(section) => routes.settingsSection(section)}
      onSectionIntent={(section) =>
        warmOrganizationSettingsSectionQuery(
          queryClient,
          { organizationId: organization.id, isAdmin },
          section
        )
      }
      backHref={canUseOrganizationHome(organizationContext) ? routes.home : WORKSPACES_PATH}
    />
  )
}
