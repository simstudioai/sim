'use client'

import { useRef } from 'react'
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
  SimWordmark,
  useScrollEdges,
} from '@sim/emcn'
import { ChevronLeft } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import {
  SETTINGS_PLANE_CHROME,
  type SettingsNavigationItem,
  type SettingsSection,
  type StandaloneSettingsPlane,
} from '@/components/settings/navigation'
import { SettingsIntentLink } from '@/components/settings/settings-intent-link'
import { usePendingSettingsSelection } from '@/components/settings/use-pending-settings-selection'
import { useScrollActiveIntoView } from '@/components/settings/use-scroll-active-into-view'
import { APP_ENTRY_PATH, LANDING_HREF } from '@/lib/navigation/paths'
import { popSettingsReturnUrl } from '@/lib/navigation/settings-return'
import { SidebarTooltip } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/sidebar-tooltip'
import {
  SIDEBAR_DIVIDER_PAD_ABOVE_CLASS,
  SIDEBAR_DIVIDER_PAD_BELOW_CLASS,
  SIDEBAR_ITEM_GAP_CLASS,
  SIDEBAR_RAIL_CHIP_CLASS,
  SIDEBAR_SECTION_GAP_CLASS,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/constants'
import { useSidebarSectionCollapse } from '@/hooks/use-sidebar-section-collapse'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

interface SettingsNavigationGroup {
  key: string
  title: string
}

interface SidebarSettingsItem<
  SectionKey extends SettingsSection,
> extends SettingsNavigationItem<SectionKey> {
  locked?: boolean
}

interface SettingsSidebarProps<SectionKey extends SettingsSection> {
  activeSection: string
  plane: StandaloneSettingsPlane
  groups: readonly SettingsNavigationGroup[]
  hrefForSection: (section: SectionKey) => string
  onSectionIntent?: (section: SectionKey) => void
  items: readonly SidebarSettingsItem<SectionKey>[]
  isCollapsed?: boolean
  showCollapsedTooltips?: boolean
  backHref?: string
}

export function SettingsSidebar<SectionKey extends SettingsSection>({
  activeSection,
  plane,
  groups,
  hrefForSection,
  onSectionIntent,
  items,
  isCollapsed = false,
  showCollapsedTooltips = false,
  backHref = APP_ENTRY_PATH,
}: SettingsSidebarProps<SectionKey>) {
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const scrollContentRef = useRef<HTMLDivElement>(null)
  const router = useRouter()
  const { activeSection: selectedSection, navigateToSection } =
    usePendingSettingsSelection(activeSection)
  const selectedGroupKey = items.find((item) => item.id === selectedSection)?.group
  const selectedGroupTitle = groups.find((group) => group.key === selectedGroupKey)?.title
  const sectionCollapse = useSidebarSectionCollapse(
    isCollapsed,
    'settings',
    selectedGroupTitle ? { id: selectedSection, title: selectedGroupTitle } : null
  )

  const requestLeave = useSettingsDirtyStore((state) => state.requestLeave)
  const scrollEdges = useScrollEdges(scrollContainerRef, {
    contentRef: scrollContentRef,
    enabled: !isCollapsed,
  })

  useScrollActiveIntoView(scrollContainerRef, selectedSection)

  return (
    <>
      <div
        className={cn(
          plane === 'organization' && SIDEBAR_SECTION_GAP_CLASS,
          SIDEBAR_ITEM_GAP_CLASS,
          SIDEBAR_DIVIDER_PAD_ABOVE_CLASS,
          'flex shrink-0 flex-col px-2'
        )}
      >
        {/* Both stay buttons, not Links: leaving settings must run the unsaved-changes guard. */}
        {SETTINGS_PLANE_CHROME[plane].showWordmark ? (
          <button
            type='button'
            aria-label='Sim home'
            onClick={() => requestLeave(() => window.location.assign(LANDING_HREF))}
            className='flex h-7.5 shrink-0 items-center rounded-md px-2 transition-colors hover-hover:bg-[var(--surface-hover)]'
          >
            <SimWordmark />
          </button>
        ) : (
          <SidebarTooltip label='Back' enabled={showCollapsedTooltips}>
            <Chip
              fullWidth
              leftIcon={ChevronLeft}
              className={SIDEBAR_RAIL_CHIP_CLASS}
              onClick={() => requestLeave(() => router.push(popSettingsReturnUrl(backHref)))}
            >
              <span className='sidebar-collapse-hide'>Back</span>
            </Chip>
          </SidebarTooltip>
        )}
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
          {groups
            .map((group) => ({
              ...group,
              items: items.filter((item) => item.group === group.key),
            }))
            .filter((group) => group.items.length > 0)
            .map((group, index) => (
              <Section
                key={group.key}
                label={group.title}
                labelClassName='sidebar-collapse-hide'
                empty={null}
                collapse={sectionCollapse(group.title)}
                className={cn(index > 0 && SIDEBAR_SECTION_GAP_CLASS, 'shrink-0')}
              >
                <div className={cn(SIDEBAR_ITEM_GAP_CLASS, 'flex flex-col px-2')}>
                  {group.items.map((item) => {
                    const Icon = item.icon
                    const active = selectedSection === item.id
                    const href = hrefForSection(item.id)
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
                          onIntent={() => {
                            if (!active) onSectionIntent?.(item.id)
                          }}
                          className={cn(
                            chipVariants({ active, fullWidth: true }),
                            SIDEBAR_RAIL_CHIP_CLASS
                          )}
                          onNavigate={(event) => {
                            if (active) {
                              event.preventDefault()
                              return
                            }
                            event.preventDefault()
                            const { isDirty, navigationBlocked } = useSettingsDirtyStore.getState()
                            if (!isDirty && !navigationBlocked) {
                              navigateToSection(item.id, href)
                              return
                            }
                            requestLeave(() => navigateToSection(item.id, href))
                          }}
                        >
                          <Icon className={chipContentIconClass} />
                          <OverflowText
                            label={item.label}
                            className='sidebar-collapse-hide'
                            tooltipEnabled={!showCollapsedTooltips}
                          />
                          {item.locked && (
                            <Badge
                              variant='mono'
                              className='sidebar-collapse-hide ml-auto shrink-0'
                            >
                              Plan
                            </Badge>
                          )}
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
