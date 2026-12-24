'use client'

import { type ReactNode, useCallback } from 'react'
import { Tabs as BaseTabs } from '@base-ui/react/tabs'
import { Button } from '#emcn/components/button/button'
import { ButtonSlot } from '#emcn/components/button/trigger-slot'
import { ScrollArea } from '#emcn/components/scroll-area/scroll-area'
import { useScrollEdges } from '#emcn/components/scroll-area/use-scroll-edges'
import listStyles from '#emcn/components/tabs/tab-list.shared.module.css'
import styles from '#emcn/components/tabs/tabs.module.css'

interface TabsProps {
  label: string
  items: readonly { id: string; label: string; content: ReactNode }[]
  current: string
  onSelect: (id: string) => void
  actions?: ReactNode
}

interface TabRowProps {
  label: string
  /** The lane: an element with the shared `lane` class holding the tab buttons. */
  children: ReactNode
  actions?: ReactNode
}

/**
 * Scrolls the row, and only the row, so the current tab clears the end fade when the row first
 * draws: a page late in the row opens with its own tab in view. How far clear is the row's
 * `scroll-padding-inline` (component-roles.css), which focus scrolling honours too.
 */
function revealCurrentTab(navigation: HTMLDivElement | null) {
  const row = navigation?.firstElementChild
  const tab = row?.querySelector('[aria-current="page"], [aria-selected="true"]')
  if (!(row instanceof HTMLElement) || !tab) return
  const style = getComputedStyle(row)
  const clearance = Number.parseFloat(style.scrollPaddingInlineEnd) || 0
  const view = row.getBoundingClientRect()
  const box = tab.getBoundingClientRect()
  const rtl = style.direction === 'rtl'
  const hidden = rtl ? view.left + clearance - box.left : box.right - (view.right - clearance)
  if (hidden > 0) row.scrollLeft += rtl ? -hidden : hidden
}

/**
 * The one tab row (L365), for tabs over panels and for tabs that are pages alike. Labels sit on the
 * text edge and their surfaces reach `--padding-control` past it, as Home's rows and composer do. One
 * row scrolls when it does not fit, its fade ends at the text edge rather than past it, and it opens
 * scrolled to the current tab.
 */
export function TabRow({ label, children, actions }: TabRowProps) {
  return (
    <div className={styles.contentHeader}>
      <div ref={revealCurrentTab} className={styles.contentNavigation} data-overhang=''>
        <ScrollArea label={label} axis='horizontal' hideScrollbar>
          {children}
        </ScrollArea>
      </div>
      {actions && <div className={styles.contentActions}>{actions}</div>}
    </div>
  )
}

/**
 * Tabs over panels on one page (L365, L431): default buttons with native tab keyboard navigation, and
 * optional actions beside them. The panel starts `--gap-section` below the tabs (L437), and in a
 * dialog it scrolls beneath them.
 */
export function Tabs({ label, items, current, onSelect, actions }: TabsProps) {
  const panelEdges = useScrollEdges<HTMLDivElement>()
  const panelRef = useCallback(
    (panel: HTMLDivElement | null) => (panel?.closest('dialog') ? panelEdges(panel) : undefined),
    [panelEdges]
  )
  return (
    <BaseTabs.Root
      className={styles.contentRoot}
      value={current}
      onValueChange={(value) => {
        if (typeof value === 'string') onSelect(value)
      }}
    >
      <TabRow label={label} actions={actions}>
        <BaseTabs.List className={listStyles.lane} aria-label={label} activateOnFocus>
          {items.map((item) => (
            <ButtonSlot.Provider key={item.id} value={{ render: <BaseTabs.Tab value={item.id} /> }}>
              <Button>{item.label}</Button>
            </ButtonSlot.Provider>
          ))}
        </BaseTabs.List>
      </TabRow>
      {items.map((item) => (
        <BaseTabs.Panel key={item.id} ref={panelRef} value={item.id} className={styles.contentPane}>
          {item.content}
        </BaseTabs.Panel>
      ))}
    </BaseTabs.Root>
  )
}
