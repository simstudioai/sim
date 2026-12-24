'use client'

import { useMemo } from 'react'
import { Badge, chipContentIconClass, cn } from '@sim/emcn'
import { Building, Lock } from '@sim/emcn/icons'
import { useParams, usePathname } from 'next/navigation'
import { useWorkspaceAccessRequestFeatures } from '@/components/access-requests/permission-access-boundary'
import {
  getOrganizationSettingsHref,
  getSettingsPermissionConfigKey,
  isSelfHostedOverrideEnabled,
  ORGANIZATION_PLANE_UNIFIED_SECTIONS,
} from '@/components/settings/navigation'
import { useSettingsNavigationState } from '@/components/settings/settings-navigation-provider'
import {
  SettingsSidebar as SharedSettingsSidebar,
  type SettingsSidebarItem,
} from '@/components/settings/settings-sidebar'
import { useSession } from '@/lib/auth/client'
import { getSubscriptionAccessState } from '@/lib/billing/client'
import { canViewWorkspaceBillingSettings } from '@/lib/billing/workspace-permissions'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { hasBrowserAgent, hasDesktopSettings } from '@/lib/desktop'
import { pageAccessConfig } from '@/lib/permission-groups/features'
import { useWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { useWorkspacePermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import {
  allNavigationItems,
  resolveSettingsSection,
  sectionConfig,
  type SettingsSection,
} from '@/app/workspace/[workspaceId]/settings/navigation'
import { useForkingAvailable } from '@/hooks/queries/fork-availability'
import { useInboxConfig } from '@/hooks/queries/inbox'
import { useUserPermissionConfig } from '@/hooks/queries/permission-groups'
import { useHydrated } from '@/hooks/use-hydrated'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { useSettingsNavigation } from '@/hooks/use-settings-navigation'

interface SettingsSidebarProps {
  isCollapsed?: boolean
  showCollapsedTooltips?: boolean
}

/** The workspace plane's settings sidebar: which sections this viewer sees, drawn by the shared one. */
export function SettingsSidebar({
  isCollapsed = false,
  showCollapsedTooltips = false,
}: SettingsSidebarProps) {
  const params = useParams()
  const workspaceId = params.workspaceId as string
  const pathname = usePathname()
  const hydrated = useHydrated()
  const { signalIntent } = useSettingsNavigationState()
  const { getSettingsHref } = useSettingsNavigation()

  const { data: session } = useSession()
  const hostContext = useWorkspaceHostContext()
  const deployment = useDeploymentShape()
  const { hosted, billingEnabled } = deployment
  const { data: inboxConfig } = useInboxConfig(workspaceId)

  const { config } = usePermissionConfig()
  const { data: userPermissionConfig } = useUserPermissionConfig(workspaceId)
  const managesPersonalApiKeys = userPermissionConfig?.managesPersonalApiKeys ?? false
  const permissionConfig = useMemo(
    () => pageAccessConfig(config, managesPersonalApiKeys),
    [config, managesPersonalApiKeys]
  )
  const accessRequests = useWorkspaceAccessRequestFeatures()
  const requestableFeatureKeys = accessRequests.requestableFeatureKeys
  const forkingAvailable = useForkingAvailable(workspaceId)
  const { userPermissions } = useWorkspacePermissionsContext()
  const canAdminWorkspace = userPermissions.hasAdminRole

  const userId = session?.user?.id

  const isOrgAdminOrOwner = hostContext.viewer.isHostOrganizationAdmin
  const organizationSettingsId = hostContext.viewer.isHostOrganizationMember
    ? hostContext.hostOrganizationId
    : null
  const subscriptionAccess = getSubscriptionAccessState(hostContext.ownerBilling)
  const inboxEntitled = inboxConfig?.entitled ?? false
  const hasEnterprisePlan = subscriptionAccess.hasUsableEnterpriseAccess

  const isSuperUser = session?.user?.role === 'admin'

  const navigationItems = useMemo(() => {
    return allNavigationItems.filter((item) => {
      /**
       * Organization sections live in the organization's own settings (linked above); a personal
       * workspace has none of them but its own billing.
       */
      if (
        ORGANIZATION_PLANE_UNIFIED_SECTIONS.has(item.id) &&
        (hostContext.hostOrganizationId || item.id !== 'billing')
      ) {
        return false
      }
      if (item.id === 'requests') {
        return Boolean(hostContext.hostOrganizationId)
      }

      if (item.requiresDesktopSurface) {
        const available =
          item.requiresDesktopSurface === 'browser' ? hasBrowserAgent() : hasDesktopSettings()
        if (!hydrated || !available) return false
      }

      if (item.hideWhenBillingDisabled && !billingEnabled) {
        return false
      }

      if (item.id === 'billing' && !canViewWorkspaceBillingSettings(hostContext, userId)) {
        return false
      }

      if (
        item.id === 'secrets' &&
        permissionConfig.hideSecretsTab &&
        !requestableFeatureKeys.has('hideSecretsTab')
      ) {
        return false
      }
      if (
        item.id === 'apikeys' &&
        permissionConfig.hideApiKeysTab &&
        !requestableFeatureKeys.has('hideApiKeysTab')
      ) {
        return false
      }
      if (
        item.id === 'inbox' &&
        permissionConfig.hideInboxTab &&
        !requestableFeatureKeys.has('hideInboxTab')
      ) {
        return false
      }
      if (
        item.id === 'mcp' &&
        permissionConfig.disableMcpTools &&
        !requestableFeatureKeys.has('disableMcpTools')
      ) {
        return false
      }
      if (
        item.id === 'custom-tools' &&
        permissionConfig.disableCustomTools &&
        !requestableFeatureKeys.has('disableCustomTools')
      ) {
        return false
      }
      if (
        item.id === 'sandboxes' &&
        permissionConfig.hideSandboxesTab &&
        !requestableFeatureKeys.has('hideSandboxesTab')
      ) {
        return false
      }
      if (item.id === 'forks' && !(forkingAvailable && canAdminWorkspace)) {
        return false
      }
      if (item.id === 'custom-blocks' && !hostContext.hostOrganizationId) {
        return false
      }

      if (isSelfHostedOverrideEnabled(item.selfHostedOverride, deployment)) return true

      const orgAdminSatisfied = isOrgAdminOrOwner || item.allowNonOrgAdmin

      if (
        item.requiresEnterprise &&
        (!hasEnterprisePlan || !orgAdminSatisfied) &&
        !item.showWhenLocked
      ) {
        return false
      }

      if (item.requiresMax && !subscriptionAccess.hasUsableMaxAccess && !item.showWhenLocked) {
        return false
      }

      if (item.requiresHosted && !hosted) {
        return false
      }

      if (item.requiresAdminRole && !isSuperUser) {
        return false
      }

      return true
    })
  }, [
    deployment,
    hosted,
    billingEnabled,
    hasEnterprisePlan,
    subscriptionAccess.hasUsableMaxAccess,
    hostContext,
    userId,
    isOrgAdminOrOwner,
    permissionConfig,
    requestableFeatureKeys,
    isSuperUser,
    forkingAvailable,
    canAdminWorkspace,
    hydrated,
  ])

  const segments = pathname?.split('/') ?? []
  const settingsIndex = segments.indexOf('settings')
  const routeSegment = settingsIndex !== -1 ? segments[settingsIndex + 1] : undefined
  const routeSection: SettingsSection =
    (routeSegment && resolveSettingsSection(routeSegment)?.id) || 'general'

  const items: SettingsSidebarItem<SettingsSection>[] = navigationItems
    .sort((left, right) => left.order - right.order)
    .map((item) => {
      const accessFeature = getSettingsPermissionConfigKey(item.id)
      const permissionRestricted = accessFeature ? permissionConfig[accessFeature] : false
      const isLocked =
        !isSelfHostedOverrideEnabled(item.selfHostedOverride, deployment) &&
        item.requiresMax &&
        (item.id === 'inbox' ? !inboxEntitled : !subscriptionAccess.hasUsableMaxAccess)
      return {
        id: item.id,
        label: item.label,
        icon: item.icon,
        group: item.section,
        ariaLabel: permissionRestricted ? `${item.label}: access required` : undefined,
        trailing: (
          <>
            {permissionRestricted && (
              <Lock
                className={cn('sidebar-collapse-hide ml-auto', chipContentIconClass)}
                aria-hidden
              />
            )}
            {isLocked && (
              <Badge variant='mono' className='sidebar-collapse-hide ml-auto shrink-0'>
                Max
              </Badge>
            )}
          </>
        ),
      }
    })
  if (organizationSettingsId) {
    items.push({
      id: 'organization',
      label: 'Organization settings',
      icon: Building,
      group: 'workspace',
      href: getOrganizationSettingsHref(organizationSettingsId, 'members'),
    })
  }

  return (
    <SharedSettingsSidebar
      plane='workspace'
      activeSection={routeSection}
      groups={sectionConfig}
      items={items}
      hrefForSection={(section) => getSettingsHref({ section })}
      onSectionIntent={(section) => {
        const accessFeature = getSettingsPermissionConfigKey(section)
        if (!accessFeature || !permissionConfig[accessFeature]) signalIntent(section)
      }}
      backHref={`/workspace/${workspaceId}`}
      isCollapsed={isCollapsed}
      showCollapsedTooltips={showCollapsedTooltips}
    />
  )
}
