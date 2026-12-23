'use client'

import { useState } from 'react'
import { ActivityRow, Badge, Checkbox, ChipConfirmModal, ChipTabs, EmptyLine } from '@sim/emcn'
import { ArrowLeftRight, FolderInput } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { isApiClientError, isBlockingQueryError } from '@/lib/api/client/errors'
import {
  MAX_RETIRED_ITEMS_PER_MOVE,
  MOVABLE_RETIRED_ITEM_KINDS,
  RETIRED_WORKSPACE_REPORT_KINDS,
  type RetiredWorkspaceCounts,
  type RetiredWorkspaceItem,
  type RetiredWorkspaceReportKind,
} from '@/lib/api/contracts/v2/retired-workspaces'
import { countLabel } from '@/lib/core/utils/count-label'
import { formatFileSize } from '@/lib/uploads/utils/file'
import { deletionText } from '@/app/o/[organizationId]/settings/workspaces/format'
import {
  MoveItemsModal,
  type SelectedItem,
} from '@/app/o/[organizationId]/settings/workspaces/move-items-modal'
import { TransferWorkspaceModal } from '@/app/o/[organizationId]/settings/workspaces/transfer-workspace-modal'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import {
  useDeleteRetiredWorkspace,
  useRetiredWorkspaceItems,
  useRetiredWorkspaceReport,
} from '@/hooks/queries/organization-workspaces'

const KIND_LABELS: Record<RetiredWorkspaceReportKind, string> = {
  workflow: 'Workflows',
  schedule: 'Schedules',
  deployment: 'Deployments',
  knowledge_base: 'Knowledge bases',
  table: 'Tables',
  file: 'Files',
}

const KIND_OPTIONS = RETIRED_WORKSPACE_REPORT_KINDS.map((value) => ({
  value,
  label: KIND_LABELS[value],
}))

const DEPLOYMENT_LABELS = {
  api: 'API',
  chat: 'Chat',
  webhook: 'Webhook trigger',
  mcp_server: 'MCP server',
} as const

const STATUS_LABELS = { moved: 'Moved', deleted: 'Deleted' } as const

const SCHEDULE_STATUS_LABELS = { disabled: 'Disabled', completed: 'Completed' } as const

function total(counts: RetiredWorkspaceCounts[RetiredWorkspaceReportKind]): number {
  return counts.pending + counts.moved + counts.deleted
}

function usageText(item: RetiredWorkspaceItem): string {
  if (item.lastUsedAt) return `Last used ${formatDate(new Date(item.lastUsedAt))}`
  return item.usage === 'never_used' ? 'No runs recorded' : 'No usage recorded'
}

/** What a row says about one item beside its name. */
function itemDescription(item: RetiredWorkspaceItem): string {
  const parts: (string | null)[] = (() => {
    switch (item.kind) {
      case 'workflow':
        return [
          item.isDeployed ? 'Deployed' : 'Not deployed',
          countLabel(item.runCount, 'run'),
          usageText(item),
        ]
      case 'schedule':
        return [
          item.cronExpression,
          item.scheduleStatus === 'active' ? null : SCHEDULE_STATUS_LABELS[item.scheduleStatus],
          usageText(item),
        ]
      case 'deployment':
        return [
          DEPLOYMENT_LABELS[item.deploymentType],
          item.identifier,
          item.isActive ? null : 'Off',
          item.isPublic ? 'Public' : null,
          usageText(item),
        ]
      case 'knowledge_base':
        return [countLabel(item.documentCount, 'document'), usageText(item)]
      case 'table':
        return [countLabel(item.rowCount, 'row'), usageText(item)]
      case 'file':
        return [item.sizeBytes === null ? null : formatFileSize(item.sizeBytes), usageText(item)]
    }
  })()
  return [item.movedTo ? `Moved to ${item.movedTo.name}` : null, ...parts]
    .filter(Boolean)
    .join(' · ')
}

interface RetiredWorkspaceReportProps {
  organizationId: string
  workspaceId: string
  kind: RetiredWorkspaceReportKind
  onKindChange: (kind: RetiredWorkspaceReportKind) => void
  onClose: () => void
}

/**
 * What a departed member's retired workspace holds, one kind at a time, with whether each item was
 * used and what became of it, so an administrator can decide what to keep before it is deleted.
 * Items are moved out, and the workspace is transferred or deleted, from here; once deleted, only
 * its record is left.
 */
export function RetiredWorkspaceReport({
  organizationId,
  workspaceId,
  kind,
  onKindChange,
  onClose,
}: RetiredWorkspaceReportProps) {
  const report = useRetiredWorkspaceReport(organizationId, workspaceId)
  const items = useRetiredWorkspaceItems(organizationId, workspaceId, kind)
  const {
    error,
    hasNextPage,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
    isPending,
    fetchNextPage,
    refetch,
  } = items
  const itemsBlocked = isBlockingQueryError(items)
  const data = itemsBlocked ? undefined : items.data
  const rows = data?.pages.flatMap((page) => page.items) ?? []
  const [action, setAction] = useState<'move' | 'transfer' | 'delete' | null>(null)
  /** Kept across kinds, so items that need each other can move together. */
  const [selected, setSelected] = useState<SelectedItem[]>([])
  const deleteWorkspace = useDeleteRetiredWorkspace()

  const notFound = isApiClientError(report.error) && report.error.status === 404
  const reportBlocked = isBlockingQueryError(report)
  const reportData = reportBlocked ? undefined : report.data
  const workspace = reportData?.workspace
  /** The workspace while it can still be transferred or deleted; another admin may have done it. */
  const actionable = workspace?.deletedAt ? undefined : workspace
  const counts = reportData?.counts
  const movableKind = MOVABLE_RETIRED_ITEM_KINDS.find((option) => option === kind)
  const toggle = (item: SelectedItem, checked: boolean) =>
    setSelected((current) => [
      ...current.filter((other) => other.kind !== item.kind || other.id !== item.id),
      ...(checked ? [item] : []),
    ])
  /** Deleted with nothing recorded, which zeros would state as having held nothing. */
  const unrecorded =
    Boolean(workspace?.deletedAt) &&
    counts !== undefined &&
    RETIRED_WORKSPACE_REPORT_KINDS.every((option) => total(counts[option]) === 0)

  if (report.isPending) return <SettingsPanel back={{ onSelect: onClose }} />

  return (
    <>
      <SettingsPanel
        back={{ onSelect: onClose }}
        title={workspace?.name ?? 'Retired workspace'}
        meta={
          workspace
            ? [
                workspace.member?.name,
                workspace.deletedAt || !workspace.deletesAt
                  ? deletionText(workspace)
                  : `${deletionText(workspace)} unless you transfer it or the member rejoins`,
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        actions={
          actionable
            ? [
                {
                  id: 'move',
                  label: selected.length > 0 ? `Move ${selected.length}` : 'Move',
                  icon: FolderInput,
                  disabled: selected.length === 0 || selected.length > MAX_RETIRED_ITEMS_PER_MOVE,
                  disabledReason:
                    selected.length === 0
                      ? 'Select items to move'
                      : selected.length > MAX_RETIRED_ITEMS_PER_MOVE
                        ? `Move up to ${MAX_RETIRED_ITEMS_PER_MOVE} items at a time`
                        : undefined,
                  onSelect: () => setAction('move'),
                },
                { label: 'Transfer', icon: ArrowLeftRight, onSelect: () => setAction('transfer') },
                deleteAction(() => setAction('delete')),
              ]
            : []
        }
      >
        {report.error && !notFound && (
          <SettingsQueryErrorState
            error={report.error}
            fallback="Couldn't load the workspace"
            isRetrying={report.isFetching}
            onRetry={() => void report.refetch()}
          />
        )}
        {notFound ? (
          <EmptyLine>Report not found</EmptyLine>
        ) : reportBlocked ? null : unrecorded ? (
          <EmptyLine>There's no record of what this workspace held</EmptyLine>
        ) : (
          <>
            <ChipTabs
              aria-label='Kind of item'
              value={kind}
              onChange={onKindChange}
              options={KIND_OPTIONS}
            />
            {itemsBlocked ? (
              <SettingsQueryErrorState
                error={error}
                fallback="Couldn't load items"
                isRetrying={isFetching}
                onRetry={() => void refetch()}
              />
            ) : isPending ? null : (
              <>
                {error && !isFetchNextPageError && (
                  <SettingsQueryErrorState
                    error={error}
                    fallback="Couldn't refresh items"
                    isRetrying={isFetching}
                    onRetry={() => void refetch()}
                  />
                )}
                <SettingsList
                  title={KIND_LABELS[kind]}
                  empty={`No ${KIND_LABELS[kind].toLowerCase()}`}
                >
                  {rows.map((item) => (
                    <ActivityRow
                      key={item.id}
                      readOnly
                      leading={
                        actionable && movableKind ? (
                          item.status === 'pending' ? (
                            <Checkbox
                              size='sm'
                              aria-label={`Select ${item.name}`}
                              checked={selected.some(
                                (other) => other.kind === movableKind && other.id === item.id
                              )}
                              onCheckedChange={(checked) =>
                                toggle(
                                  {
                                    kind: movableKind,
                                    id: item.id,
                                    name: item.name,
                                    startsWorkflows: item.kind === 'table' && item.startsWorkflows,
                                  },
                                  checked === true
                                )
                              }
                            />
                          ) : (
                            <span className='size-3.5 shrink-0' />
                          )
                        ) : undefined
                      }
                      title={item.name}
                      detail={itemDescription(item)}
                      textMetadata={
                        item.status === 'pending' ? undefined : (
                          <Badge>{STATUS_LABELS[item.status]}</Badge>
                        )
                      }
                    />
                  ))}
                </SettingsList>
                <SettingsListPagination
                  hasNextPage={hasNextPage}
                  isFetchingNextPage={isFetchingNextPage}
                  isFetchNextPageError={isFetchNextPageError}
                  error={error}
                  fetchNextPage={fetchNextPage}
                  fallback="Couldn't load more items"
                />
              </>
            )}
          </>
        )}
      </SettingsPanel>

      {action === 'move' && actionable && (
        <MoveItemsModal
          organizationId={organizationId}
          workspaceId={workspaceId}
          items={selected}
          onClose={(gone) => {
            setSelected((current) =>
              current.filter(
                (item) => !gone.some((other) => other.kind === item.kind && other.id === item.id)
              )
            )
            setAction(null)
          }}
          onMoved={() => {
            setSelected([])
            setAction(null)
          }}
        />
      )}
      {action === 'transfer' && actionable && (
        <TransferWorkspaceModal
          organizationId={organizationId}
          workspace={actionable}
          onClose={() => setAction(null)}
          onTransferred={onClose}
        />
      )}
      <ChipConfirmModal
        open={action === 'delete' && Boolean(actionable)}
        onOpenChange={(open) => {
          if (!open) setAction(null)
        }}
        title='Delete workspace'
        text={
          actionable
            ? [
                { text: actionable.name, bold: true },
                ` and its workflows, files and history are deleted${actionable.deletesAt ? ` now instead of on ${formatDate(new Date(actionable.deletesAt))}` : ''}`,
              ]
            : undefined
        }
        confirm={{
          label: 'Delete',
          pendingLabel: 'Deleting…',
          onClick: async () => {
            await deleteWorkspace.mutateAsync({ organizationId, workspaceId })
            onClose()
          },
        }}
      />
    </>
  )
}
