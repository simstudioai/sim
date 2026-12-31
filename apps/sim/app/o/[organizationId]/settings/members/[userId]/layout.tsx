import type { ReactNode } from 'react'
import { SettingsHeaderProvider, SettingsHeaderShell } from '@/components/settings/settings-header'

interface OrganizationMemberLayoutProps {
  children: ReactNode
}

export default function OrganizationMemberLayout({ children }: OrganizationMemberLayoutProps) {
  return (
    <SettingsHeaderProvider>
      <SettingsHeaderShell meta={{ title: 'Member' }}>{children}</SettingsHeaderShell>
    </SettingsHeaderProvider>
  )
}
