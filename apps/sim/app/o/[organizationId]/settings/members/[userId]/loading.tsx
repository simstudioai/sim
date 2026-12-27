'use client'

import { useParams, useRouter } from 'next/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'
import { organizationRoutes } from '@/lib/navigation/paths'

/** The member page's Back while authorization and the member load. */
export default function OrganizationMemberLoading() {
  const { organizationId } = useParams<{ organizationId: string }>()
  const router = useRouter()

  return (
    <SettingsPanel
      title='Member'
      back={{
        onSelect: () =>
          leaveToSettingsPage(
            router,
            organizationRoutes(organizationId).settingsSection('members')
          ),
      }}
    />
  )
}
