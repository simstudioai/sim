'use client'

import { type ReactNode, useEffect, useRef } from 'react'
import {
  Chip,
  chipContentIconClass,
  chipVariants,
  cn,
  focusRingClass,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeClass,
  Section,
  SimWordmark,
  useScrollEdges,
} from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import {
  SETTINGS_PLANE_CHROME,
  type SettingsNavigationItem,
  type StandaloneSettingsPlane,
} from '@/components/settings/navigation'
import { SettingsIntentLink } from '@/components/settings/settings-intent-link'
import { usePendingSettingsSelection } from '@/components/settings/use-pending-settings-selection'
import { APP_ENTRY_PATH, LANDING_HREF } from '@/lib/navigation/paths'
import { popSettingsReturnUrl } from '@/lib/navigation/settings-return'
import { SidebarTooltip } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/sidebar-tooltip'
import {
  SIDEBAR_EDGE_PAD_ABOVE_CLASS,
  SIDEBAR_EDGE_PAD_BELOW_CLASS,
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

export interface SettingsSidebarItem<
  SectionKey extends string,
> extends SettingsNavigationItem<SectionKey> {
  /** After the label: a plan badge or an access lock. */
  trailing?: ReactNode
  ariaLabel?: string
  /** A row that leaves this settings plane: a plain link, never the selected row. */
  href?: string
}

interface SettingsSidebarProps<SectionKey extends string> {
  activeSection: string
  plane: StandaloneSettingsPlane | 'workspace'
  groups: readonly SettingsNavigationGroup[]
  hrefForSection: (section: SectionKey) => string
  onSectionIntent?: (section: SectionKey) => void
  items: readonly SettingsSidebarItem<SectionKey>[]
  isCollapsed?: boolean
  showCollapsedTooltips?: boolean
  backHref?: string
}

export function SettingsSidebar<SectionKey extends string>({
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

  // A short window scrolls the nav: the open section must never sit under its fade.
  useEffect(() => {
    scrollContainerRef.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [selectedSection])

  /** Inside the app sidebar, under its top row; the standalone shell has no row above. */
  const inAppSidebar = plane === 'workspace' || plane === 'organization'

  return (
    <>
      <div
        className={cn(
          inAppSidebar && SIDEBAR_SECTION_GAP_CLASS,
          SIDEBAR_ITEM_GAP_CLASS,
          SIDEBAR_EDGE_PAD_ABOVE_CLASS,
          'flex shrink-0 flex-col px-2'
        )}
      >
        {/* Both stay buttons, not Links: leaving settings must run the unsaved-changes guard. */}
        {plane !== 'workspace' && SETTINGS_PLANE_CHROME[plane].showWordmark ? (
          <button
            type='button'
            aria-label='Sim home'
            onClick={() => requestLeave(() => window.location.assign(LANDING_HREF))}
            className={cn(
              'flex h-7.5 shrink-0 items-center rounded-md px-2 transition-colors hover-hover:bg-[var(--surface-hover)]',
              focusRingClass
            )}
          >
            <SimWordmark />
          </button>
        ) : (
          <SidebarTooltip label='Back' enabled={showCollapsedTooltips}>
            <Chip
              fullWidth
              leftIcon={ArrowLeft}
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
          SIDEBAR_EDGE_PAD_BELOW_CLASS,
          SIDEBAR_EDGE_PAD_ABOVE_CLASS,
          scrollFadeClass,
          // The fade starts below the top padding, so rows scrolled under Back never show a sliver.
          // Its 40px band is taller than a section label and its lead-in (30px), so a label whose
          // rows are hidden below the edge is faded with them rather than left crisp on its own.
          // The scroll padding keeps the open row clear of either band.
          'flex flex-1 scroll-pt-12.5 scroll-pb-10 flex-col overflow-x-hidden overflow-y-auto [--overflow-fade-size:2.5rem] [--scroll-fade-inset:0.625rem]'
        )}
        {...scrollFadeAttributes(scrollEdges)}
      >
        {/* With the region's own padding, the bottom padding outlasts the 40px fade, so the last item clears it before the fade turns off. */}
        <div ref={scrollContentRef} className='flex flex-col pb-8'>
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
                    const active = !item.href && selectedSection === item.id
                    const href = item.href ?? hrefForSection(item.id)
                    return (
                      <SidebarTooltip
                        key={item.id}
                        label={item.label}
                        enabled={showCollapsedTooltips}
                      >
                        <SettingsIntentLink
                          data-settings-navigation='managed'
                          href={href}
                          replace={!item.href}
                          scroll={item.href ? undefined : false}
                          aria-current={active ? 'page' : undefined}
                          aria-label={item.ariaLabel}
                          onIntent={() => {
                            if (!active && !item.href) onSectionIntent?.(item.id)
                          }}
                          className={cn(
                            chipVariants({ active, fullWidth: true }),
                            SIDEBAR_RAIL_CHIP_CLASS
                          )}
                          onNavigate={(event) => {
                            const { isDirty, navigationBlocked } = useSettingsDirtyStore.getState()
                            const clean = !isDirty && !navigationBlocked
                            if (item.href) {
                              if (clean) return
                              event.preventDefault()
                              requestLeave(() => router.push(href))
                              return
                            }
                            event.preventDefault()
                            if (active) return
                            if (clean) {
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
                          {item.trailing}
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
