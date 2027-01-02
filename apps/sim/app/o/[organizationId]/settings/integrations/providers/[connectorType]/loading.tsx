'use client'

import { useParams } from 'next/navigation'
import { SettingsDetailLoading } from '@/components/settings/settings-detail-loading'
import { organizationRoutes } from '@/lib/navigation/paths'

/** The integration page's Back while authorization and the integration load. */
export default function OrganizationProviderLoading() {
  const { organizationId } = useParams<{ organizationId: string }>()

  return (
    <SettingsDetailLoading
      backHref={organizationRoutes(organizationId).settingsSection('integrations')}
      title='Integration'
    />
  )
}
