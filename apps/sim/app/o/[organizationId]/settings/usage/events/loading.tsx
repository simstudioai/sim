'use client'

import { useParams, useRouter } from 'next/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'
import { organizationRoutes } from '@/lib/navigation/paths'

/** The usage events page's Back and title while authorization and the events load. */
export default function OrganizationUsageEventsLoading() {
  const { organizationId } = useParams<{ organizationId: string }>()
  const router = useRouter()

  return (
    <SettingsPanel
      back={{
        onSelect: () =>
          leaveToSettingsPage(router, organizationRoutes(organizationId).settingsSection('usage')),
      }}
      title='Usage events'
    />
  )
}
