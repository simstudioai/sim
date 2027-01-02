import type { ReactNode } from 'react'
import { SettingsHeaderProvider, SettingsHeaderShell } from '@/components/settings/settings-header'

interface SecretDetailLayoutProps {
  children: ReactNode
}

/** A secret's detail and its loading frame share the settings header and 700px column. */
export default function SecretDetailLayout({ children }: SecretDetailLayoutProps) {
  return (
    <SettingsHeaderProvider>
      <SettingsHeaderShell meta={{ title: 'Secret' }}>{children}</SettingsHeaderShell>
    </SettingsHeaderProvider>
  )
}
