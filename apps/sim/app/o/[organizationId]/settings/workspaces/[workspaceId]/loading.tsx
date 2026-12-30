'use client'

import { useParams } from 'next/navigation'
import { SettingsDetailLoading } from '@/components/settings/settings-detail-loading'
import { organizationRoutes } from '@/lib/navigation/paths'

/** The workspace page's Back while authorization and the roster load. */
export default function OrganizationWorkspaceLoading() {
  const { organizationId } = useParams<{ organizationId: string }>()

  return (
    <SettingsDetailLoading
      backHref={organizationRoutes(organizationId).settingsSection('workspaces')}
      title='Workspace'
    />
  )
}
