'use client'

import { type ReactNode, useRef } from 'react'
import { Button, type ButtonIcon } from '@sim/emcn/button'
import { ScrollArea } from '@sim/emcn/scroll-area'
import styles from '@/app/(product)/_components/chat/panel/panel-tabs.module.css'

export interface PanelTab {
  id: string
  label: string
  icon?: ButtonIcon
  content: ReactNode
}

interface PanelTabsProps {
  tabs: readonly PanelTab[]
  current: string
  expanded: boolean
  onSelect: (id: string) => void
  onRemove: (id: string) => void
  /** The current tab's own commands, before the panel's. */
  actions?: ReactNode
  /** Opens a new tab on the panel's launcher. */
  onAdd: () => void
  onExpand: () => void
  onHide: () => void
}

/**
 * The panel's frame (docs/platform-brief.md L503, L539–541): one row on the sidebar's top line with
 * the tabs as wrap buttons that scroll sideways, each closed from the × always at its right, a +
 * after them, and expand and close at the row's end; the current tab fills the rest.
 */
export function PanelTabs({
  tabs,
  current,
  expanded,
  onSelect,
  onRemove,
  actions,
  onAdd,
  onExpand,
  onHide,
}: PanelTabsProps) {
  const strip = useRef<HTMLDivElement>(null)
  function remove(id: string) {
    const focused = strip.current?.contains(document.activeElement) ?? false
    onRemove(id)
    // The closed tab's × leaves with it, so focus moves to the tab that is current now.
    if (focused)
      requestAnimationFrame(() =>
        strip.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()
      )
  }
  return (
    <>
      <header className={styles.header} data-desktop-drag='' data-expanded={expanded || undefined}>
        <div ref={strip} className={styles.strip}>
          <ScrollArea label='Chat panel tabs' axis='horizontal' hideScrollbar>
            <div className={styles.tabs}>
              {tabs.map((tab) => (
                <Button
                  key={tab.id}
                  iconLeft={tab.icon}
                  selected={tab.id === current}
                  onClick={() => onSelect(tab.id)}
                  onRemove={() => remove(tab.id)}
                  removeAt='end'
                >
                  {tab.label}
                </Button>
              ))}
            </div>
          </ScrollArea>
          <Button iconLeft='I074' label='New panel tab' onClick={onAdd} />
        </div>
        <div className={styles.actions}>
          {actions}
          <span className={styles.expand}>
            <Button
              iconLeft={expanded ? 'I053' : 'I060'}
              label={expanded ? 'Restore split panel' : 'Expand panel'}
              onClick={onExpand}
            />
          </span>
          <Button iconLeft='I038' label='Close chat panel' onClick={onHide} />
        </div>
      </header>
      {tabs.map((tab) => (
        <div key={tab.id} className={styles.pane} hidden={tab.id !== current}>
          {tab.content}
        </div>
      ))}
    </>
  )
}
