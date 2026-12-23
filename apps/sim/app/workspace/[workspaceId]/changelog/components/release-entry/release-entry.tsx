'use client'

import { useRef, useState } from 'react'
import { Badge, Chip, cn, EmptyLine, RowActionsMenu, toast } from '@sim/emcn'
import Link from 'next/link'
import { ResourceLoadError } from '@/components/resource-states'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { ChangelogRelease } from '@/lib/api/contracts/changelog'
import { ReleaseWorkflows } from '@/app/workspace/[workspaceId]/changelog/components/release-workflows/release-workflows'
import { editAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { FileViewer } from '@/app/workspace/[workspaceId]/files/components/file-viewer'
import { useWorkspaceFileRecord } from '@/hooks/queries/workspace-files'

interface ReleaseEntryProps {
  workspaceId: string
  release: ChangelogRelease
  canEdit: boolean
  onEditDetails: (release: ChangelogRelease) => void
}

const DATE_FORMAT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })

/** One shipped release: the date and version rail, then its title, body, and change lines. */
export function ReleaseEntry({ workspaceId, release, canEdit, onEditDetails }: ReleaseEntryProps) {
  const saveRef = useRef<(() => Promise<void>) | null>(null)
  const saveFailedRef = useRef(false)
  const [editingBody, setEditingBody] = useState(false)
  const [savingBody, setSavingBody] = useState(false)
  const file = useWorkspaceFileRecord(workspaceId, release.fileId)

  return (
    <article className='grid grid-cols-1 gap-x-10 gap-y-3 border-t border-[var(--border)] pt-12 first:border-t-0 first:pt-0 @min-[760px]/changelog:grid-cols-[132px_minmax(0,1fr)]'>
      <aside className='top-8 flex h-fit flex-col gap-2 @min-[760px]/changelog:sticky'>
        <span className='text-sm text-[var(--text-primary)]'>
          {DATE_FORMAT.format(new Date(release.publishedAt))}
        </span>
        <div>
          <Badge>{`v${release.version}`}</Badge>
        </div>
        <ReleaseWorkflows workspaceId={workspaceId} workflows={release.workflows} />
      </aside>

      <div className='flex min-w-0 flex-col gap-6'>
        <div className='flex items-start gap-3'>
          <div className='flex min-w-0 flex-1 flex-col gap-1.5'>
            <h2 className='text-lg leading-tight text-[var(--text-primary)]'>{release.title}</h2>
            <p className='text-sm text-[var(--text-muted)]'>{release.bumpReason}</p>
          </div>
          {canEdit &&
            (editingBody ? (
              <Chip
                variant='primary'
                disabled={savingBody}
                onClick={async () => {
                  setSavingBody(true)
                  saveFailedRef.current = false
                  try {
                    await saveRef.current?.()
                  } catch (error) {
                    if (!saveFailedRef.current)
                      toast.error("Couldn't save notes", {
                        description: getUserFacingErrorMessage(error, ''),
                      })
                    saveFailedRef.current = true
                  } finally {
                    setSavingBody(false)
                  }
                  if (!saveFailedRef.current) setEditingBody(false)
                }}
              >
                {savingBody ? 'Saving…' : 'Save'}
              </Chip>
            ) : (
              <RowActionsMenu
                label={`Actions for ${release.title}`}
                actions={[
                  editAction(() => setEditingBody(true), undefined, 'Edit notes'),
                  editAction(() => onEditDetails(release), undefined, 'Edit title and version'),
                ]}
              />
            ))}
        </div>

        {file.error && (
          <ResourceLoadError
            message={getUserFacingErrorMessage(file.error, "Couldn't load release notes")}
            isRetrying={file.isFetching}
            onRetry={() => void file.refetch()}
          />
        )}
        {isBlockingQueryError(file) ? null : file.data === null ? (
          <EmptyLine>File not found</EmptyLine>
        ) : file.data ? (
          <div
            className={cn(
              editingBody ? 'rounded-lg border border-[var(--border)]' : '-mx-4 -my-6 md:-mx-8'
            )}
          >
            <FileViewer
              key={`${file.data.id}:${editingBody}`}
              file={file.data}
              workspaceId={workspaceId}
              canEdit={editingBody}
              readOnly={!editingBody}
              saveRef={saveRef}
              onSaveError={(error) => {
                saveFailedRef.current = true
                toast.error("Couldn't save notes", {
                  description: getUserFacingErrorMessage(error, ''),
                })
              }}
            />
          </div>
        ) : null}

        {release.changes.length > 0 && (
          <ul className='flex flex-col gap-2.5'>
            {release.changes.map((change) => (
              <li key={change.id} className='flex gap-3'>
                <span className='mt-2 size-1 shrink-0 rounded-full bg-[var(--text-icon)]' />
                {change.chatId ? (
                  <Link
                    href={`/workspace/${workspaceId}/chat/${change.chatId}`}
                    className='min-w-0 flex-1 text-sm text-[var(--text-primary)] underline-offset-4 hover:underline'
                  >
                    {change.text}
                  </Link>
                ) : (
                  <span className='min-w-0 flex-1 text-sm text-[var(--text-primary)]'>
                    {change.text}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </article>
  )
}
