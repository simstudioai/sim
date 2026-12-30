'use client'

import { useParams } from 'next/navigation'
import { SettingsDetailLoading } from '@/components/settings/settings-detail-loading'
import { organizationRoutes } from '@/lib/navigation/paths'

/** The generic secrets page's Back and title while authorization and the secrets load. */
export default function OrganizationSecretsLoading() {
  const { organizationId } = useParams<{ organizationId: string }>()

  return (
    <SettingsDetailLoading
      backHref={organizationRoutes(organizationId).settingsSection('integrations')}
      title='Generic secrets'
    />
  )
}
