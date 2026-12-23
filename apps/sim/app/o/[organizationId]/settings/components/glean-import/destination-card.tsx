'use client'

import { ActivityRow, Badge, OverflowText } from '@sim/emcn'
import { IdentityTile } from '@/components/identity-tile/identity-tile'
import type { GleanImport, GleanImportReport } from '@/lib/api/contracts/glean-import'
import { getWorkspaceInitial } from '@/lib/workspaces/initials'
import { folderedResourceListHref } from '@/app/workspace/[workspaceId]/components/folders'
import { openLinkAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useWorkspacesQuery } from '@/hooks/queries/workspace'

interface DestinationCardProps {
  state: GleanImport
  report: GleanImportReport
  /** Before the first import it says where things will go; after, where they are. */
  stage: 'before' | 'after'
}

/**
 * The personal workspace files come over into, by name. A person can own another workspace with
 * the same name, so it is tagged and linked rather than only named.
 */
export function DestinationCard({ state, report, stage }: DestinationCardProps) {
  const workspaceId = state.personalWorkspaceId
  const { data: workspaces } = useWorkspacesQuery(workspaceId !== null)
  const workspace = workspaces?.find(({ id }) => id === workspaceId)
  // Named or not shown: a placeholder name beside the tag would read as a workspace of that name.
  if (!workspace) return null
  const folder = report.folder?.workspaceId === workspace.id ? report.folder : null
  const isAfter = stage === 'after'

  return (
    <SettingsSection label={isAfter ? 'Imported to' : 'Imports to'}>
      <ActivityRow
        readOnly
        flush
        leading={
          <IdentityTile initial={getWorkspaceInitial(workspace.name)} logoUrl={workspace.logoUrl} />
        }
        title={
          <span className='flex min-w-0 items-center gap-2'>
            <OverflowText label={workspace.name} className='text-sm text-[var(--text-primary)]' />
            <Badge>Personal</Badge>
          </span>
        }
        detail={
          isAfter
            ? folder && 'Documents, chats and agents are in its “From Glean” folder.'
            : 'Documents, chats and agents go in its “From Glean” folder.'
        }
        actions={
          <SettingsRowActions
            subject={workspace.name}
            actions={[
              isAfter && folder
                ? {
                    ...openLinkAction(
                      folderedResourceListHref('file', folder.workspaceId, folder.id),
                      'Open folder'
                    ),
                    primary: true,
                  }
                : {
                    ...openLinkAction(`/workspace/${workspace.id}`, 'Open workspace'),
                    primary: true,
                  },
            ]}
          />
        }
      />
    </SettingsSection>
  )
}
