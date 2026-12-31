import type { ReactNode } from 'react'
import { SettingsHeaderProvider, SettingsHeaderShell } from '@/components/settings/settings-header'

interface OrganizationWorkspaceLayoutProps {
  children: ReactNode
}

export default function OrganizationWorkspaceLayout({
  children,
}: OrganizationWorkspaceLayoutProps) {
  return (
    <SettingsHeaderProvider>
      <SettingsHeaderShell meta={{ title: 'Workspace' }}>{children}</SettingsHeaderShell>
    </SettingsHeaderProvider>
  )
}
