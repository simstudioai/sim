'use client'

import { RequestsPanel } from '@/app/(product)/_components/access-requests/requests-panel'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { useWorkspaceSettingsSection } from '@/app/(product)/_lib/data/workspace-settings'
import type { WorkspaceSettingsSectionProps } from '@/app/(product)/workspace/[workspaceId]/settings/_components/section-registry'

/** The viewer's requests filed in this workspace; host organization administrators also review. */
export default function RequestsSection({ workspaceId }: WorkspaceSettingsSectionProps) {
  const { hostContext } = useWorkspaceSettingsSection(workspaceId, 'requests')
  const reviewer = hostContext?.viewer.isHostOrganizationAdmin
  return (
    <>
      <SettingsPageHeader />
      <RequestsPanel
        scope={{ kind: 'workspace', workspaceId }}
        reviewOrganizationId={(reviewer && hostContext?.hostOrganizationId) || undefined}
      />
    </>
  )
}
