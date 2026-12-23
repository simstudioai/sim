'use client'

import { useState } from 'react'
import { EmptyLine, useScrollEdges } from '@sim/emcn'
import { Rss } from '@sim/emcn/icons'
import { PermissionAccessBoundary } from '@/components/access-requests/permission-access-boundary'
import { ResourceLoadError } from '@/components/resource-states'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { ChangelogRelease } from '@/lib/api/contracts/changelog'
import {
  ReleaseDetailsModal,
  ReleaseEntry,
} from '@/app/workspace/[workspaceId]/changelog/components'
import ChangelogLoading from '@/app/workspace/[workspaceId]/changelog/loading'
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
  const loadBlocked = isBlockingQueryError(query)
  const data = loadBlocked ? undefined : query.data
  const releases = data?.pages.flatMap((page) => page.releases) ?? []

  return (
    <Resource>
      <Resource.Header icon={Rss} title='Changelog' />
      {query.error && (loadBlocked || !query.isFetchNextPageError) && (
        <ResourceLoadError
          message={getUserFacingErrorMessage(query.error, "Couldn't load the changelog")}
          isRetrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
      {!data ? null : releases.length === 0 ? (
        <EmptyLine inset='page'>No releases yet</EmptyLine>
      ) : (
        <Resource.Body
          width='page'
          ref={setScrollElement}
          scrollClassName='@container/changelog'
          scrollEdges={edges}
          className='gap-8 pt-4'
        >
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
            fallback="Couldn't load older releases"
          />
        </Resource.Body>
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
