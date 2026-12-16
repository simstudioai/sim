'use client'

import { useMemo } from 'react'
import { getDesktopUpdates, isDesktopApp } from '@/lib/desktop'
import { DOCS_URL } from '@/lib/help-links'
import { captureClientEvent } from '@/lib/posthog/client'
import { toast } from '@/lib/toast/sink'
import type { ShellHelp } from '@/app/(product)/_lib/data/models/shell'
import {
  type PlatformOrganization,
  surfaceHref,
} from '@/app/(product)/_lib/data/organization-model'
import { signOutAndLeave } from '@/app/(product)/_lib/data/session'
import { requestSettingsLeave } from '@/app/(product)/_lib/data/settings-guard'
import type { ShellDestination } from '@/app/(product)/_lib/shared/shell'
import {
  desktopUpdateActionLabel,
  hasAvailableDesktopUpdate,
  useDesktopUpdateState,
} from '@/hooks/use-desktop-update-state'

/** The only desktop build offered is for macOS. iPadOS reports itself as a Mac, but with touch. */
function canInstallMacApp() {
  if (typeof navigator === 'undefined' || isDesktopApp()) return false
  return /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints <= 1
}

function useHelp(organization: PlatformOrganization): ShellHelp {
  const updateState = useDesktopUpdateState()
  const { hosted } = organization.deployment
  return useMemo<ShellHelp>(
    () => ({
      documentationUrl: DOCS_URL,
      downloadUrl: hosted && canInstallMacApp() ? '/api/desktop/update/download' : undefined,
      desktopUpdate: hasAvailableDesktopUpdate(updateState)
        ? {
            label: desktopUpdateActionLabel(updateState),
            disabled: updateState.status === 'downloading',
            run: () => {
              const updates = getDesktopUpdates()
              if (updateState.status === 'ready') updates?.install()
              else if (updateState.status === 'available') updates?.check()
            },
          }
        : undefined,
      onDocumentationOpened: () => captureClientEvent('docs_opened', { source: 'help_menu' }),
    }),
    [updateState, hosted]
  )
}

/** The shell actions that need no list: identity, account, help and leaving Settings. */
export function useLiveAccountActions(
  organization: PlatformOrganization,
  destinations: readonly ShellDestination[]
) {
  const { canInviteMembers } = organization.viewer
  const help = useHelp(organization)
  const landing =
    destinations.find((item) => item.id !== 'settings')?.value ??
    surfaceHref(organization, '/settings')
  const { anonymous } = organization.navFlags
  return useMemo(
    () => ({
      organization: { canInvite: canInviteMembers },
      help,
      signOut: anonymous
        ? undefined
        : () =>
            void signOutAndLeave('/login?fromLogout=true').then((left) => {
              if (!left) toast.error('Failed to sign out. Please try again.')
            }),
      requestLeave: requestSettingsLeave,
      settingsLanding: landing,
    }),
    [canInviteMembers, help, anonymous, landing]
  )
}
