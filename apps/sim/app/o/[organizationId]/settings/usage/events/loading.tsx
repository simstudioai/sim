'use client'

import { useParams } from 'next/navigation'
import { SettingsDetailLoading } from '@/components/settings/settings-detail-loading'
import { organizationRoutes } from '@/lib/navigation/paths'

/** The usage events page's Back and title while authorization and the events load. */
export default function OrganizationUsageEventsLoading() {
  const { organizationId } = useParams<{ organizationId: string }>()

  return (
    <SettingsDetailLoading
      backHref={organizationRoutes(organizationId).settingsSection('usage')}
      title='Usage events'
    />
  )
}
