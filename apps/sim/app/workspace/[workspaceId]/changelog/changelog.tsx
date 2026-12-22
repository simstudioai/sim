'use client'

import { useState } from 'react'
import { cn, scrollFadeAttributes, scrollFadeClass, useScrollEdges } from '@sim/emcn'
import { Rss } from '@sim/emcn/icons'
import { PermissionAccessBoundary } from '@/components/access-requests/permission-access-boundary'
import type { ChangelogRelease } from '@/lib/api/contracts/changelog'
import {
  ReleaseDetailsModal,
  ReleaseEntry,
} from '@/app/workspace/[workspaceId]/changelog/components'
import ChangelogLoading from '@/app/workspace/[workspaceId]/changelog/loading'
import {
  ResourceEmptyLine,
  ResourceLoadError,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { useChangelogReleases } from '@/hooks/queries/changelog'

interface ChangelogProps {
  workspaceId: string
}

/** Every release Sim published in this workspace, newest first. */
export function Changelog({ workspaceId }: ChangelogProps) {
  return (
    <PermissionAccessBoundary configKey='hideFilesTab'>
      <ChangelogContent workspaceId={workspaceId} />
    </PermissionAccessBoundary>
  )
}

function ChangelogContent({ workspaceId }: ChangelogProps) {
  const canEdit = useUserPermissionsContext().canEdit === true
  const query = useChangelogReleases(workspaceId)
  const [editing, setEditing] = useState<ChangelogRelease | null>(null)
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const edges = useScrollEdges(scrollElement)

  if (query.isPending) return <ChangelogLoading />
  const releases = query.data?.pages.flatMap((page) => page.releases) ?? []

  return (
    <Resource>
      <Resource.Header icon={Rss} title='Changelog' />
      {query.error && !query.data ? (
        <div className='px-4 md:px-page-inline'>
          <ResourceLoadError
            message={query.error.message}
            isRetrying={query.isFetching}
            onRetry={() => void query.refetch()}
          />
        </div>
      ) : releases.length === 0 ? (
        <ResourceEmptyLine>No releases yet</ResourceEmptyLine>
      ) : (
        <div
          ref={setScrollElement}
          className={cn(
            '@container/changelog min-h-0 flex-1 overflow-y-auto px-4 pb-[env(safe-area-inset-bottom)] md:[scrollbar-gutter:stable_both-edges] md:px-page-inline',
            scrollFadeClass
          )}
          {...scrollFadeAttributes(edges)}
        >
          <div className='mx-auto flex w-full max-w-page flex-col gap-8 pb-page-block'>
            {releases.map((release) => (
              <ReleaseEntry
                key={release.id}
                workspaceId={workspaceId}
                release={release}
                canEdit={canEdit}
                onEditDetails={setEditing}
              />
            ))}
            <SettingsListPagination
              hasNextPage={query.hasNextPage}
              isFetchingNextPage={query.isFetchingNextPage}
              isFetchNextPageError={query.isFetchNextPageError}
              error={query.error}
              fetchNextPage={query.fetchNextPage}
              fallback='Failed to load older releases'
            />
          </div>
        </div>
      )}
      {editing && (
        <ReleaseDetailsModal
          key={editing.id}
          workspaceId={workspaceId}
          release={editing}
          onClose={() => setEditing(null)}
        />
      )}
    </Resource>
  )
}
