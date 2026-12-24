'use client'

import { createContext, type ReactNode, type Ref, useContext } from 'react'
import { createPortal } from 'react-dom'
import { getSettingsSectionMeta, type SettingsPlane } from '@/components/settings/navigation'
import {
  type SettingsAction,
  type SettingsBackAction,
  type SettingsHeaderSearch,
  useSettingsHeader,
  useSettingsHeaderSlots,
} from '@/components/settings/settings-header'

interface SettingsSectionContextValue {
  /** A standalone plane resolves its own heading; the workspace shell passes `meta` instead. */
  plane?: Exclude<SettingsPlane, 'workspace'>
  section: string
  meta?: {
    label: string
    docsLink?: string
  }
}

const SettingsSectionContext = createContext<SettingsSectionContextValue | null>(null)

interface SettingsSectionProviderProps extends SettingsSectionContextValue {
  children: ReactNode
}

export function SettingsSectionProvider({
  plane,
  section,
  meta,
  children,
}: SettingsSectionProviderProps) {
  return (
    <SettingsSectionContext.Provider value={{ plane, section, meta }}>
      {children}
    </SettingsSectionContext.Provider>
  )
}

interface SettingsPanelBaseProps {
  children?: ReactNode
  actions?: SettingsAction[]
  search?: SettingsHeaderSearch
  /** The page's view tabs (`ChipTabs`), under the title and above the search. */
  tabs?: ReactNode
  docsLink?: string
  scrollContainerRef?: Ref<HTMLDivElement>
}

type SettingsPanelProps = SettingsPanelBaseProps &
  (
    | {
        back: SettingsBackAction
        title?: string
        /** A detail page's data line under the title (email, owner and date, reach), never prose. */
        meta?: string
      }
    | {
        back?: undefined
        title?: never
        meta?: never
      }
  )

export function SettingsPanel({
  children,
  actions,
  back,
  search,
  tabs,
  title,
  meta,
  docsLink,
  scrollContainerRef,
}: SettingsPanelProps) {
  const context = useContext(SettingsSectionContext)
  const section =
    context?.meta ??
    (context?.plane ? getSettingsSectionMeta(context.plane, context.section) : null)

  useSettingsHeader({
    title: title ?? section?.label,
    meta,
    docsLink: docsLink ?? section?.docsLink,
    back,
    actions,
    search,
    scrollContainerRef,
  })

  const slots = useSettingsHeaderSlots()

  return (
    <>
      {search?.trailing && slots?.searchTrailing
        ? createPortal(search.trailing, slots.searchTrailing)
        : null}
      {tabs && (slots?.tabs ? createPortal(tabs, slots.tabs) : tabs)}
      {children}
    </>
  )
}
