import type { ReactNode } from 'react'
import { SettingsHeaderProvider, SettingsHeaderShell } from '@/components/settings/settings-header'

interface OrganizationUsageEventsLayoutProps {
  children: ReactNode
}

/** Usage events and its loading frame share the settings header and 700px column. */
export default function OrganizationUsageEventsLayout({
  children,
}: OrganizationUsageEventsLayoutProps) {
  return (
    <SettingsHeaderProvider>
      <SettingsHeaderShell meta={{ title: 'Usage events' }}>{children}</SettingsHeaderShell>
    </SettingsHeaderProvider>
  )
}
