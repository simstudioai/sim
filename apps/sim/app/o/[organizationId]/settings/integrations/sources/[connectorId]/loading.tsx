'use client'

import { useParams, useRouter } from 'next/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'
import { organizationRoutes } from '@/lib/navigation/paths'

/** The connection page's Back while authorization and the connection load. */
export default function OrganizationSourceLoading() {
  const { organizationId } = useParams<{ organizationId: string }>()
  const router = useRouter()

  return (
    <SettingsPanel
      title='Connection'
      back={{
        onSelect: () =>
          leaveToSettingsPage(
            router,
            organizationRoutes(organizationId).settingsSection('integrations')
          ),
      }}
    />
  )
}
