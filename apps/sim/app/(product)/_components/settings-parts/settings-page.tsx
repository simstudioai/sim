'use client'

import { type ReactNode, useContext, useEffect, useId, useRef, useState } from 'react'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import { parseAsString, useQueryState } from 'nuqs'
import { createPortal } from 'react-dom'
import { DirectoryBack } from '@/app/(product)/_components/resource-directory/resource-directory'
import {
  SettingsHeaderSlotContext,
  type SettingsHeadingLevel,
  SettingsPageContext,
} from '@/app/(product)/_components/settings-parts/settings-heading'
import styles from '@/app/(product)/_components/settings-parts/settings-page.module.css'
import { SETTING_ROW_PARAM } from '@/app/(product)/_lib/shared/settings-search'

const ROW_WAIT_MS = 4_000

/** A one-shot signal: nullable with no default, and stripped once answered. */
const settingRowParser = parseAsString.withOptions({ history: 'replace', scroll: false })

/**
 * Brings the row a Settings search result named into view once the section renders it, which may
 * be a chunk and a read away. The param is stripped when the row is found or the wait lapses,
 * because a conditional row may never come, and so a second click on the same result reveals it again.
 */
function useSettingRowReveal() {
  const [row, setRow] = useQueryState(SETTING_ROW_PARAM, settingRowParser)
  const rootRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const root = rootRef.current
    if (!row || !root) return
    const selector = `[data-setting-label="${CSS.escape(row)}"]`
    const observer = new MutationObserver(reveal)
    const timer = setTimeout(settle, ROW_WAIT_MS)
    function stop() {
      observer.disconnect()
      clearTimeout(timer)
    }
    function settle() {
      stop()
      void setRow(null)
    }
    function reveal() {
      const element = root?.querySelector(selector)
      if (!element) return
      element.scrollIntoView({ block: 'center' })
      settle()
    }
    observer.observe(root, { childList: true, subtree: true })
    reveal()
    return stop
  }, [row, setRow])
  return rootRef
}

interface SettingsBodyProps {
  title: string
  /** The page's one-line summary under its title, from the Settings navigation metadata. */
  description?: string
  headingLevel: SettingsHeadingLevel
  /**
   * Where the page's Back goes, for a page framed outside the Settings navigation (a workspace's
   * own Settings). A sub-view's `DetailHeader` brings its own, so this one steps aside for it.
   */
  back?: string
  children: ReactNode
}

/**
 * The one body every settings page, organization or workspace, renders in: Paper's settings column,
 * the reveal of a row a Settings search result named, and the page's title and description for
 * the open section's {@link SettingsPageHeader}. The body draws no heading of its own: the section
 * renders exactly one header, the page's or a sub-view's `DetailHeader`, so a sub-view never stacks
 * under the page title, and the page shows one way back. The surrounding chrome (breadcrumb, tab
 * bar, navigation) stays outside.
 */
export function SettingsBody({
  title,
  description,
  headingLevel,
  back,
  children,
}: SettingsBodyProps) {
  const headingId = useId()
  const reveal = useSettingRowReveal()
  const [headerActions, attachHeaderActions] = useState<HTMLElement | null>(null)
  const [subview, attachSubview] = useState<HTMLElement | null>(null)
  return (
    <SettingsPageContext.Provider value={{ title, description, headingLevel, headingId }}>
      <SettingsHeaderSlotContext.Provider
        value={{ element: headerActions, attach: attachHeaderActions, attachSubview }}
      >
        {back && !subview && <DirectoryBack href={back} />}
        <section ref={reveal} className={styles.body} aria-labelledby={headingId}>
          {children}
        </section>
      </SettingsHeaderSlotContext.Provider>
    </SettingsPageContext.Provider>
  )
}

interface SettingsPageHeaderProps {
  /** The page's commands, top right beside its title: its `SettingsSaveBar` among them. */
  actions?: ReactNode
}

/**
 * The page's title and description, as its navigation entry names them, with the page's actions
 * on the right. A section renders it in its main view and a sub-view renders `DetailHeader`
 * instead, so the page has one header. Outside a {@link SettingsBody} there is no page to name, so
 * it renders nothing.
 */
export function SettingsPageHeader({ actions }: SettingsPageHeaderProps = {}) {
  const page = useContext(SettingsPageContext)
  const slot = useContext(SettingsHeaderSlotContext)
  if (!page) return null
  return (
    <PageOverflow>
      <header className={styles.header}>
        <div className={styles.heading}>
          {page.headingLevel === 'h1' ? (
            <h1 id={page.headingId} data-type='T076'>
              {page.title}
            </h1>
          ) : (
            <h2 id={page.headingId} data-type='T076'>
              {page.title}
            </h2>
          )}
          {page.description && <p data-type='T043'>{page.description}</p>}
        </div>
        <div ref={slot?.attach} className={styles.actions}>
          {actions}
        </div>
      </header>
    </PageOverflow>
  )
}

/**
 * Places a part's actions, such as a form's `SettingsSaveBar`, top right in the page's header or
 * its sub-view's `DetailHeader`, for a form that sits below the header which renders it. Outside a
 * {@link SettingsBody} there is no header, so the actions stay where they are rendered.
 */
export function SettingsHeaderActions({ children }: { children: ReactNode }) {
  const slot = useContext(SettingsHeaderSlotContext)
  if (!slot) return children
  return slot.element ? createPortal(children, slot.element) : null
}
