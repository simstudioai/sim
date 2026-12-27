'use client'

import { useParams, useRouter } from 'next/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'
import { organizationRoutes } from '@/lib/navigation/paths'

/** The workspace page's Back while authorization and the roster load. */
export default function OrganizationWorkspaceLoading() {
  const { organizationId } = useParams<{ organizationId: string }>()
  const router = useRouter()

  return (
    <SettingsPanel
      title='Workspace'
      back={{
        onSelect: () =>
          leaveToSettingsPage(
            router,
            organizationRoutes(organizationId).settingsSection('workspaces')
          ),
      }}
    />
  )
}
