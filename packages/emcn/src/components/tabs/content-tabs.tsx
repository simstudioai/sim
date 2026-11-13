'use client'

import type { ReactNode } from 'react'
import { Tabs as BaseTabs } from '@base-ui/react/tabs'
import { Button } from '#emcn/components/button/button'
import { ButtonSlot } from '#emcn/components/button/trigger-slot'
import { ScrollArea } from '#emcn/components/scroll-area/scroll-area'
import listStyles from '#emcn/components/tabs/tab-list.shared.module.css'
import styles from '#emcn/components/tabs/tabs.module.css'

interface ContentTabsProps {
  label: string
  items: readonly { id: string; label: string; content: ReactNode }[]
  current: string
  onSelect: (id: string) => void
  actions?: ReactNode
}

/**
 * Tabs over panels on one page (L365, L431): default buttons with native tab keyboard navigation, and
 * optional actions beside them. The panel starts `--gap-section` below the tabs (L437).
 */
export function ContentTabs({ label, items, current, onSelect, actions }: ContentTabsProps) {
  return (
    <BaseTabs.Root
      className={styles.contentRoot}
      value={current}
      onValueChange={(value) => {
        if (typeof value === 'string') onSelect(value)
      }}
    >
      <div className={styles.contentHeader}>
        <div className={styles.contentNavigation}>
          <ScrollArea label={label} axis='horizontal' hideScrollbar>
            <BaseTabs.List className={listStyles.lane} aria-label={label} activateOnFocus>
              {items.map((item) => (
                <ButtonSlot.Provider
                  key={item.id}
                  value={{ render: <BaseTabs.Tab value={item.id} /> }}
                >
                  <Button>{item.label}</Button>
                </ButtonSlot.Provider>
              ))}
            </BaseTabs.List>
          </ScrollArea>
        </div>
        {actions && <div className={styles.contentActions}>{actions}</div>}
      </div>
      {items.map((item) => (
        <BaseTabs.Panel key={item.id} value={item.id} className={styles.contentPane}>
          {item.content}
        </BaseTabs.Panel>
      ))}
    </BaseTabs.Root>
  )
}
