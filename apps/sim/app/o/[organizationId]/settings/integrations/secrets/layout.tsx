import type { ReactNode } from 'react'
import { SettingsHeaderProvider, SettingsHeaderShell } from '@/components/settings/settings-header'

interface OrganizationSecretsLayoutProps {
  children: ReactNode
}

/** Generic secrets and its loading frame share the settings header and 700px column. */
export default function OrganizationSecretsLayout({ children }: OrganizationSecretsLayoutProps) {
  return (
    <SettingsHeaderProvider>
      <SettingsHeaderShell meta={{ title: 'Generic secrets' }}>{children}</SettingsHeaderShell>
    </SettingsHeaderProvider>
  )
}
