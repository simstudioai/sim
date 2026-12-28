import type { ReactNode } from 'react'
import { SettingsHeaderProvider, SettingsHeaderShell } from '@/components/settings/settings-header'

interface CustomSourceLayoutProps {
  children: ReactNode
}

export default function CustomSourceLayout({ children }: CustomSourceLayoutProps) {
  return (
    <SettingsHeaderProvider>
      <SettingsHeaderShell meta={{ title: 'Custom MCP server' }}>{children}</SettingsHeaderShell>
    </SettingsHeaderProvider>
  )
}
