import type { ReactNode } from 'react'
import { getSession } from '@/lib/auth'
import { isMothershipModelSelectorEnabled, isPlanModeEnabled } from '@/lib/mothership/feature-flags'
import { ExtensionPrivacy } from '@/app/extension/privacy'
import { ExtensionProviders } from '@/app/extension/providers'
import { ExtensionSignIn } from '@/app/extension/sign-in'
import { ExtensionTheme } from '@/app/extension/theme'

interface ExtensionShellProps {
  children: ReactNode
  origins: string[]
}

export async function ExtensionShell({ children, origins }: ExtensionShellProps) {
  const session = await getSession()
  if (!session?.user)
    return (
      <>
        <ExtensionPrivacy />
        <ExtensionTheme origins={origins} />
        <ExtensionSignIn />
      </>
    )
  const [modelSelectorEnabled, planModeEnabled] = await Promise.all([
    isMothershipModelSelectorEnabled(),
    isPlanModeEnabled(session.user.id).catch(() => false),
  ])
  return (
    <>
      <ExtensionPrivacy />
      <ExtensionTheme origins={origins} />
      <ExtensionProviders
        origins={origins}
        userId={session.user.id}
        modelSelectorEnabled={modelSelectorEnabled}
        planModeEnabled={planModeEnabled}
      >
        {children}
      </ExtensionProviders>
    </>
  )
}
