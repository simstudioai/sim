'use client'

import { useRef, useState } from 'react'
import {
  Avatar,
  chipActiveSurfaceClass,
  cn,
  EmptyLine,
  Label,
  OverflowText,
  RowActionsMenu,
} from '@sim/emcn'
import { Columns2, Pencil, RefreshCw, SendToBack } from '@sim/emcn/icons'
import { formatRelativeTime } from '@sim/utils/formatting'
import { toastError } from '@/lib/api/client/error-toast'
import type { WorkflowDeploymentVersionResponse } from '@/lib/workflows/persistence/utils'
import { InlineRenameInput } from '@/app/workspace/[workspaceId]/components/inline-rename-input'
import {
  StatusText,
  type StatusTone,
} from '@/app/workspace/[workspaceId]/components/resource/components/status-text'
import { VersionDescriptionModal } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/components/deploy-modal/components/general/components/version-description-modal'
import { formatVersionLabel } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/components/deploy-modal/components/general/format-version-label'
import { useUpdateDeploymentVersion } from '@/hooks/queries/deployments'

const HEADER_TEXT_CLASS = 'block truncate text-[var(--text-muted)] text-caption'
const ROW_TEXT_CLASS = 'text-[var(--text-primary)] text-caption'
const COLUMN_BASE_CLASS = 'shrink-0'
/** Text columns give way together in a narrow dialog, so Status and the ⋯ always fit. */
const SHRINKING_COLUMN_CLASS = 'min-w-0 shrink'

const COLUMN_WIDTHS = {
  VERSION: 'w-40',
  STATUS: 'w-20',
  DEPLOYED_BY: 'w-35',
  TIMESTAMP: 'flex-1 basis-20',
  ACTIONS: 'w-6',
} as const

/** The one state a row shows: live, or the latest attempt of a version that is not. */
function versionStatus(
  version: WorkflowDeploymentVersionResponse
): { label: string; tone: StatusTone } | null {
  if (version.isActive) return { label: 'Live', tone: 'settled' }
  const operation = version.latestOperationStatus
  if (operation === 'preparing' || operation === 'activating')
    return { label: 'Pending', tone: 'active' }
  if (operation === 'failed') return { label: 'Failed', tone: 'failed' }
  return null
}

interface VersionsProps {
  workflowId: string | null
  versions: WorkflowDeploymentVersionResponse[]
  versionsLoading: boolean
  isPromotingVersion: boolean
  selectedVersion: number | null
  onSelectVersion: (version: number | null) => void
  onPromoteToLive: (version: number) => void
  onLoadDeployment: (version: number) => void
  onCompare: (version: number) => void
}

/**
 * Displays a list of workflow deployment versions with actions
 * for viewing, promoting to live, renaming, and loading deployments.
 */
export function Versions({
  workflowId,
  versions,
  versionsLoading,
  isPromotingVersion,
  selectedVersion,
  onSelectVersion,
  onPromoteToLive,
  onLoadDeployment,
  onCompare,
}: VersionsProps) {
  const [editingVersion, setEditingVersion] = useState<number | null>(null)
  const [editValue, setEditValue] = useState('')
  const [descriptionModalVersion, setDescriptionModalVersion] = useState<number | null>(null)
  const renameOnClose = useRef<{ version: number; name: string | null | undefined } | null>(null)

  const renameMutation = useUpdateDeploymentVersion()

  const handleStartRename = (version: number, currentName: string | null | undefined) => {
    setEditingVersion(version)
    setEditValue(currentName || `v${version}`)
  }

  const handleSaveRename = (version: number) => {
    if (renameMutation.isPending) return
    // Clearing the name is a no-op — the version number is always the canonical reference.
    if (!workflowId || !editValue.trim()) {
      setEditingVersion(null)
      return
    }

    const currentVersion = versions.find((v) => v.version === version)
    // Compare against the `v{n}` fallback so re-submitting the displayed token saves no redundant name.
    const currentName = currentVersion?.name || `v${version}`

    if (editValue.trim() === currentName) {
      setEditingVersion(null)
      return
    }

    renameMutation.mutate(
      {
        workflowId,
        version,
        name: editValue.trim(),
      },
      {
        onSuccess: () => {
          setEditingVersion(null)
        },
        onError: (error) => toastError("Couldn't rename version", error),
      }
    )
  }

  const handleCancelRename = () => {
    setEditingVersion(null)
    setEditValue('')
  }

  const handleRowClick = (version: number) => {
    if (editingVersion === version) return
    onSelectVersion(selectedVersion === version ? null : version)
  }

  const handlePromote = (version: number) => {
    if (isPromotingVersion) return
    onPromoteToLive(version)
  }

  const descriptionModalVersionData =
    descriptionModalVersion !== null
      ? versions.find((v) => v.version === descriptionModalVersion)
      : null

  if (versionsLoading && versions.length === 0) {
    return null
  }

  const heading = <Label className='mb-2 block text-control font-medium'>Versions</Label>

  if (versions.length === 0) {
    return (
      <div>
        {heading}
        <EmptyLine>No deployments yet</EmptyLine>
      </div>
    )
  }

  return (
    <div>
      {heading}
      {/* Pulled out by its line and cell inset, so its text sits on the heading's line. */}
      <div className='-mx-4.25 overflow-hidden rounded-sm border border-[var(--border)]'>
        <div className='flex h-7.5 items-center bg-[var(--surface-1)] px-4'>
          <div className={cn(COLUMN_WIDTHS.VERSION, SHRINKING_COLUMN_CLASS)}>
            <span className={HEADER_TEXT_CLASS}>Version</span>
          </div>
          <div className={cn(COLUMN_WIDTHS.STATUS, COLUMN_BASE_CLASS)}>
            <span className={HEADER_TEXT_CLASS}>Status</span>
          </div>
          <div className={cn(COLUMN_WIDTHS.DEPLOYED_BY, SHRINKING_COLUMN_CLASS)}>
            <span className={HEADER_TEXT_CLASS}>Deployed by</span>
          </div>
          <div className={cn(COLUMN_WIDTHS.TIMESTAMP, 'min-w-0')}>
            <span className={HEADER_TEXT_CLASS}>Deployed</span>
          </div>
          <div className={cn(COLUMN_WIDTHS.ACTIONS, COLUMN_BASE_CLASS)} />
        </div>

        <div className='bg-[var(--surface-2)]'>
          {versions.map((v) => {
            const isSelected = selectedVersion === v.version
            const status = versionStatus(v)

            return (
              <div
                key={v.id}
                role='button'
                tabIndex={0}
                aria-pressed={isSelected}
                className={cn(
                  'flex h-9 cursor-pointer items-center px-4 transition-colors duration-100',
                  isSelected ? chipActiveSurfaceClass : 'hover-hover:bg-[var(--surface-hover)]'
                )}
                onClick={() => handleRowClick(v.version)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    handleRowClick(v.version)
                  }
                }}
              >
                <div className={cn(COLUMN_WIDTHS.VERSION, SHRINKING_COLUMN_CLASS, 'pr-2')}>
                  {editingVersion === v.version ? (
                    <InlineRenameInput
                      value={editValue}
                      onChange={setEditValue}
                      onSubmit={() => handleSaveRename(v.version)}
                      onCancel={handleCancelRename}
                      disabled={renameMutation.isPending}
                      className='text-caption'
                    />
                  ) : (
                    <span className={cn('flex min-w-0 items-center gap-1.5', ROW_TEXT_CLASS)}>
                      <span className='shrink-0 text-[var(--text-muted)] tabular-nums'>
                        v{v.version}
                      </span>
                      {v.name && <OverflowText label={v.name} />}
                    </span>
                  )}
                </div>

                <div
                  className={cn(COLUMN_WIDTHS.STATUS, COLUMN_BASE_CLASS, 'min-w-0 text-caption')}
                >
                  {status && <StatusText tone={status.tone}>{status.label}</StatusText>}
                </div>

                <div className={cn(COLUMN_WIDTHS.DEPLOYED_BY, SHRINKING_COLUMN_CLASS)}>
                  {v.deployedBy && (
                    <span className={cn('flex min-w-0 items-center gap-1.5', ROW_TEXT_CLASS)}>
                      <Avatar size='xs' name={v.deployedBy} aria-hidden />
                      <span className='truncate'>{v.deployedBy}</span>
                    </span>
                  )}
                </div>

                <div className={cn(COLUMN_WIDTHS.TIMESTAMP, 'min-w-0')}>
                  <span className='block truncate text-caption text-[var(--text-muted)]'>
                    {formatRelativeTime(v.createdAt)}
                  </span>
                </div>

                {/* Clicks in the menu's portal bubble through React, so they stop here, not at the row. */}
                <div
                  className={cn(
                    COLUMN_WIDTHS.ACTIONS,
                    COLUMN_BASE_CLASS,
                    'flex items-center justify-end'
                  )}
                  role='presentation'
                  onClick={(e) => e.stopPropagation()}
                >
                  <RowActionsMenu
                    label={`Actions for ${formatVersionLabel(v.version, v.name)}`}
                    edge='end'
                    // Rename starts once the menu has handed focus back, so the field keeps it.
                    onCloseAutoFocus={(event) => {
                      const pending = renameOnClose.current
                      if (!pending) return
                      renameOnClose.current = null
                      event.preventDefault()
                      handleStartRename(pending.version, pending.name)
                    }}
                    actions={() => [
                      { label: 'Compare', icon: Columns2, onSelect: () => onCompare(v.version) },
                      {
                        label: 'Rename',
                        icon: Pencil,
                        onSelect: () => {
                          renameOnClose.current = { version: v.version, name: v.name }
                        },
                      },
                      {
                        id: 'description',
                        label: v.description ? 'Edit description' : 'Add description',
                        icon: Pencil,
                        onSelect: () => setDescriptionModalVersion(v.version),
                      },
                      !v.isActive && {
                        label: 'Promote to live',
                        icon: RefreshCw,
                        disabled: isPromotingVersion,
                        disabledReason: 'Another version is being promoted',
                        onSelect: () => handlePromote(v.version),
                      },
                      {
                        label: 'Load deployment',
                        icon: SendToBack,
                        onSelect: () => onLoadDeployment(v.version),
                      },
                    ]}
                  />
                </div>
              </div>
            )
          })}
        </div>

        {workflowId && descriptionModalVersionData && (
          <VersionDescriptionModal
            key={descriptionModalVersionData.version}
            open={descriptionModalVersion !== null}
            onOpenChange={(open) => !open && setDescriptionModalVersion(null)}
            workflowId={workflowId}
            version={descriptionModalVersionData.version}
            versionName={formatVersionLabel(
              descriptionModalVersionData.version,
              descriptionModalVersionData.name
            )}
            currentDescription={descriptionModalVersionData.description}
          />
        )}
      </div>
    </div>
  )
}
