'use client'

import { useParams } from 'next/navigation'
import { SettingsDetailLoading } from '@/components/settings/settings-detail-loading'
import { organizationRoutes } from '@/lib/navigation/paths'

/** The member page's Back while authorization and the member load. */
export default function OrganizationMemberLoading() {
  const { organizationId } = useParams<{ organizationId: string }>()

  return (
    <SettingsDetailLoading
      backHref={organizationRoutes(organizationId).settingsSection('members')}
      title='Member'
    />
  )
}
