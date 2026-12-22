'use client'

import { createContext, type ReactNode, type Ref, useContext } from 'react'
import { createPortal } from 'react-dom'
import { getSettingsSectionMeta, type SettingsPlane } from '@/components/settings/navigation'
import {
  type SettingsAction,
  type SettingsBackAction,
  type SettingsHeaderSearch,
  useSettingsHeader,
  useSettingsSearchTrailingSlot,
} from '@/components/settings/settings-header'

interface SettingsSectionContextValue {
  /** A standalone plane resolves its own heading; the workspace shell passes `meta` instead. */
  plane?: Exclude<SettingsPlane, 'workspace'>
  section: string
  meta?: {
    label: string
    description: string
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
  docsLink?: string
  scrollContainerRef?: Ref<HTMLDivElement>
}

type SettingsPanelProps = SettingsPanelBaseProps &
  (
    | {
        back: SettingsBackAction
        title?: string
        description?: string
      }
    | {
        back?: undefined
        title?: never
        description?: never
      }
  )

export function SettingsPanel({
  children,
  actions,
  back,
  search,
  title,
  description,
  docsLink,
  scrollContainerRef,
}: SettingsPanelProps) {
  const context = useContext(SettingsSectionContext)
  const meta =
    context?.meta ??
    (context?.plane ? getSettingsSectionMeta(context.plane, context.section) : null)

  useSettingsHeader({
    title: title ?? meta?.label,
    description: title !== undefined ? description : (description ?? meta?.description),
    docsLink: docsLink ?? meta?.docsLink,
    back,
    actions,
    search,
    scrollContainerRef,
  })

  const searchTrailingSlot = useSettingsSearchTrailingSlot()

  return (
    <>
      {search?.trailing && searchTrailingSlot
        ? createPortal(search.trailing, searchTrailingSlot)
        : null}
      {children}
    </>
  )
}
