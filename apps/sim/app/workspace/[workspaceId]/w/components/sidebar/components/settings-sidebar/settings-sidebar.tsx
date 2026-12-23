'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Badge,
  Chip,
  chipContentIconClass,
  chipVariants,
  cn,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeClass,
  Section,
  useScrollEdges,
} from '@sim/emcn'
import { Building, ChevronLeft, Lock } from '@sim/emcn/icons'
import { useParams, usePathname, useRouter } from 'next/navigation'
import { useWorkspaceAccessRequestFeatures } from '@/components/access-requests/permission-access-boundary'
import {
  type DesktopSettingsSurface,
  getOrganizationSettingsHref,
  getSettingsPermissionConfigKey,
  isSelfHostedOverrideEnabled,
  ORGANIZATION_PLANE_UNIFIED_SECTIONS,
} from '@/components/settings/navigation'
import { SettingsIntentLink } from '@/components/settings/settings-intent-link'
import { useSettingsNavigationState } from '@/components/settings/settings-navigation-provider'
import { usePendingSettingsSelection } from '@/components/settings/use-pending-settings-selection'
import { useScrollActiveIntoView } from '@/components/settings/use-scroll-active-into-view'
import { useSession } from '@/lib/auth/client'
import { getSubscriptionAccessState } from '@/lib/billing/client'
import { canViewWorkspaceBillingSettings } from '@/lib/billing/workspace-permissions'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { hasBrowserAgent, hasDesktopSettings } from '@/lib/desktop'
import { pageAccessConfig } from '@/lib/permission-groups/features'
import { useWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { useWorkspacePermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import {
  allNavigationItems,
  resolveSettingsSection,
  sectionConfig,
  type SettingsSection,
} from '@/app/workspace/[workspaceId]/settings/navigation'
import { SidebarTooltip } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/sidebar-tooltip'
import {
  SIDEBAR_DIVIDER_PAD_ABOVE_CLASS,
  SIDEBAR_DIVIDER_PAD_BELOW_CLASS,
  SIDEBAR_ITEM_GAP_CLASS,
  SIDEBAR_RAIL_CHIP_CLASS,
  SIDEBAR_SECTION_GAP_CLASS,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/constants'
import { useForkingAvailable } from '@/hooks/queries/fork-availability'
import { useInboxConfig } from '@/hooks/queries/inbox'
import { useUserPermissionConfig } from '@/hooks/queries/permission-groups'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { useSettingsNavigation } from '@/hooks/use-settings-navigation'
import { useSidebarSectionCollapse } from '@/hooks/use-sidebar-section-collapse'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

interface SettingsSidebarProps {
  isCollapsed?: boolean
  showCollapsedTooltips?: boolean
}

export function SettingsSidebar({
  isCollapsed = false,
  showCollapsedTooltips = false,
}: SettingsSidebarProps) {
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const scrollContentRef = useRef<HTMLDivElement>(null)

  const params = useParams()
  const workspaceId = params.workspaceId as string
  const pathname = usePathname()
  const router = useRouter()

  const requestLeave = useSettingsDirtyStore((s) => s.requestLeave)

  const scrollEdges = useScrollEdges(scrollContainerRef, {
    contentRef: scrollContentRef,
    enabled: !isCollapsed,
  })
  const [desktopSurfaces, setDesktopSurfaces] = useState<Record<DesktopSettingsSurface, boolean>>({
    settings: false,
    browser: false,
  })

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
  const canAdminWorkspace = userPermissions.canAdmin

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

      if (item.requiresDesktopSurface && !desktopSurfaces[item.requiresDesktopSurface]) {
        return false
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
    desktopSurfaces,
  ])

  const segments = pathname?.split('/') ?? []
  const settingsIndex = segments.indexOf('settings')
  const routeSegment = settingsIndex !== -1 ? segments[settingsIndex + 1] : undefined
  const routeSection: SettingsSection =
    (routeSegment && resolveSettingsSection(routeSegment)?.id) || 'general'
  const { activeSection, navigateToSection } = usePendingSettingsSelection(routeSection)
  const { signalIntent } = useSettingsNavigationState()
  const activeGroupKey = navigationItems.find((item) => item.id === activeSection)?.section
  const activeGroupTitle = sectionConfig.find(({ key }) => key === activeGroupKey)?.title
  const sectionCollapse = useSidebarSectionCollapse(
    isCollapsed,
    'settings',
    activeGroupTitle ? { id: activeSection, title: activeGroupTitle } : null
  )

  const { popSettingsReturnUrl, getSettingsHref } = useSettingsNavigation()

  const handleBack = useCallback(() => {
    requestLeave(() => {
      router.push(popSettingsReturnUrl(`/workspace/${workspaceId}`))
    })
  }, [requestLeave, router, popSettingsReturnUrl, workspaceId])

  useScrollActiveIntoView(scrollContainerRef, activeSection)

  useEffect(() => {
    setDesktopSurfaces({
      settings: hasDesktopSettings(),
      browser: hasBrowserAgent(),
    })
  }, [])

  return (
    <>
      <div
        className={cn(
          SIDEBAR_SECTION_GAP_CLASS,
          SIDEBAR_ITEM_GAP_CLASS,
          SIDEBAR_DIVIDER_PAD_ABOVE_CLASS,
          'flex shrink-0 flex-col px-2'
        )}
      >
        <SidebarTooltip label='Back' enabled={showCollapsedTooltips}>
          <Chip
            fullWidth
            leftIcon={ChevronLeft}
            onClick={handleBack}
            className={SIDEBAR_RAIL_CHIP_CLASS}
          >
            <span className='sidebar-collapse-hide'>Back</span>
          </Chip>
        </SidebarTooltip>
      </div>

      <div
        ref={isCollapsed ? undefined : scrollContainerRef}
        className={cn(
          SIDEBAR_DIVIDER_PAD_BELOW_CLASS,
          SIDEBAR_DIVIDER_PAD_ABOVE_CLASS,
          scrollFadeClass,
          'flex flex-1 scroll-py-4 flex-col overflow-x-hidden overflow-y-auto'
        )}
        {...scrollFadeAttributes(scrollEdges)}
      >
        {/* The extra bottom padding outlasts the 16px edge fade, so the last item clears the footer. */}
        <div ref={scrollContentRef} className='flex flex-col pb-2'>
          {sectionConfig
            .map(({ key, title }) => ({
              key,
              title,
              items: navigationItems
                .filter((item) => item.section === key)
                .sort((left, right) => left.order - right.order),
            }))
            .filter(
              ({ key, items }) =>
                items.length > 0 || (key === 'organization' && organizationSettingsId)
            )
            .map(({ key, title, items: sectionItems }, index) => (
              <Section
                key={key}
                label={title}
                labelClassName='sidebar-collapse-hide'
                empty={null}
                collapse={sectionCollapse(title)}
                className={cn(index > 0 && SIDEBAR_SECTION_GAP_CLASS, 'shrink-0')}
              >
                <div className={cn(SIDEBAR_ITEM_GAP_CLASS, 'flex flex-col px-2')}>
                  {key === 'organization' && organizationSettingsId && (
                    <SidebarTooltip label='Organization' enabled={showCollapsedTooltips}>
                      <SettingsIntentLink
                        data-settings-navigation='managed'
                        href={getOrganizationSettingsHref(organizationSettingsId, 'members')}
                        className={cn(chipVariants({ fullWidth: true }), SIDEBAR_RAIL_CHIP_CLASS)}
                        onNavigate={(event) => {
                          const { isDirty, navigationBlocked } = useSettingsDirtyStore.getState()
                          if (!isDirty && !navigationBlocked) return
                          event.preventDefault()
                          requestLeave(() =>
                            router.push(
                              getOrganizationSettingsHref(organizationSettingsId, 'members')
                            )
                          )
                        }}
                      >
                        <Building className={chipContentIconClass} />
                        <OverflowText label='Organization' className='sidebar-collapse-hide' />
                      </SettingsIntentLink>
                    </SidebarTooltip>
                  )}
                  {sectionItems.map((item) => {
                    const Icon = item.icon
                    const active = activeSection === item.id
                    const accessFeature = getSettingsPermissionConfigKey(item.id)
                    const permissionRestricted = accessFeature
                      ? permissionConfig[accessFeature]
                      : false
                    const section = item.id as SettingsSection
                    const href = getSettingsHref({ section })
                    const selfHostedUnlocked = isSelfHostedOverrideEnabled(
                      item.selfHostedOverride,
                      deployment
                    )
                    const isLocked =
                      !selfHostedUnlocked &&
                      item.requiresMax &&
                      (item.id === 'inbox'
                        ? !inboxEntitled
                        : !subscriptionAccess.hasUsableMaxAccess)
                    const content = (
                      <>
                        <Icon className={chipContentIconClass} />
                        <OverflowText
                          label={item.label}
                          className='sidebar-collapse-hide'
                          tooltipEnabled={!showCollapsedTooltips}
                        />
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
                    )

                    return (
                      <SidebarTooltip
                        key={item.id}
                        label={item.label}
                        enabled={showCollapsedTooltips}
                      >
                        <SettingsIntentLink
                          data-settings-navigation='managed'
                          href={href}
                          replace
                          scroll={false}
                          aria-current={active ? 'page' : undefined}
                          aria-label={
                            permissionRestricted ? `${item.label}: access required` : undefined
                          }
                          className={cn(
                            chipVariants({ active, fullWidth: true }),
                            SIDEBAR_RAIL_CHIP_CLASS
                          )}
                          onIntent={() => !permissionRestricted && signalIntent(section)}
                          onNavigate={(event) => {
                            if (active) {
                              event.preventDefault()
                              return
                            }
                            event.preventDefault()
                            requestLeave(() => navigateToSection(section, href))
                          }}
                        >
                          {content}
                        </SettingsIntentLink>
                      </SidebarTooltip>
                    )
                  })}
                </div>
              </Section>
            ))}
        </div>
      </div>
    </>
  )
}
