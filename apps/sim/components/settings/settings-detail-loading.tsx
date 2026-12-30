'use client'

import { useRouter } from 'next/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'

interface SettingsDetailLoadingProps {
  /** The settings page Back returns to. */
  backHref: string
  /** The record's kind, painted until the record's own name arrives. */
  title: string
}

/**
 * A settings detail page's chrome while its route loads: Back and a generic title, so the
 * header never reflows when the page mounts.
 */
export function SettingsDetailLoading({ backHref, title }: SettingsDetailLoadingProps) {
  const router = useRouter()

  return (
    <SettingsPanel back={{ onSelect: () => leaveToSettingsPage(router, backHref) }} title={title} />
  )
}
