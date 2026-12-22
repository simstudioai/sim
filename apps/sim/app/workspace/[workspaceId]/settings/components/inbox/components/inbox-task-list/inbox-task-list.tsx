'use client'

import { useMemo } from 'react'
import { ActivityRow, Badge } from '@sim/emcn'
import { Paperclip } from '@sim/emcn/icons'
import { formatRelativeTime } from '@sim/utils/formatting'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import {
  inboxTaskParsers,
  inboxTaskUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/components/inbox/search-params'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { useInboxConfig, useInboxTasks } from '@/hooks/queries/inbox'

const STATUS_BADGES: Record<
  string,
  { label: string; variant: 'gray' | 'amber' | 'green' | 'red' | 'gray-secondary' }
> = {
  received: { label: 'Received', variant: 'gray' },
  processing: { label: 'Processing', variant: 'amber' },
  completed: { label: 'Complete', variant: 'green' },
  failed: { label: 'Failed', variant: 'red' },
  rejected: { label: 'Rejected', variant: 'gray-secondary' },
}

export function InboxTaskList() {
  const params = useParams()
  const workspaceId = params.workspaceId as string

  const [{ status: statusFilter, search: searchTerm }] = useQueryStates(
    inboxTaskParsers,
    inboxTaskUrlKeys
  )

  const { data: config } = useInboxConfig(workspaceId)
  const {
    data: tasksData,
    isLoading,
    error,
    isFetching,
    refetch,
  } = useInboxTasks(workspaceId, {
    status: statusFilter,
  })

  const filteredTasks = useMemo(() => {
    if (!tasksData?.tasks) return []
    if (!searchTerm.trim()) return tasksData.tasks
    const term = searchTerm.trim().toLowerCase()
    return tasksData.tasks.filter(
      (t) =>
        t.subject?.toLowerCase().includes(term) ||
        t.fromEmail?.toLowerCase().includes(term) ||
        t.bodyPreview?.toLowerCase().includes(term)
    )
  }, [tasksData?.tasks, searchTerm])

  if (isLoading) return null
  if (error && tasksData === undefined) {
    return (
      <SettingsQueryErrorState
        error={error}
        fallback='Failed to load email tasks'
        isRetrying={isFetching}
        onRetry={() => void refetch()}
      />
    )
  }

  return (
    <>
      {filteredTasks.length === 0 && searchTerm.trim() ? (
        <SettingsEmptyState variant='inline'>{`No tasks matching "${searchTerm}"`}</SettingsEmptyState>
      ) : (
        <SettingsList
          title='Email tasks'
          empty={
            config?.address
              ? `No email tasks yet. Send an email to ${config.address} to get started.`
              : 'No email tasks yet'
          }
        >
          {filteredTasks.map((task) => {
            const statusBadge = STATUS_BADGES[task.status] || STATUS_BADGES.received
            const chatHref =
              task.chatId && (task.status === 'completed' || task.status === 'failed')
                ? `/workspace/${workspaceId}/chat/${task.chatId}`
                : null
            const row = {
              density: 'comfortable' as const,
              title: task.subject,
              detail: (
                <>
                  <span className='block truncate'>{task.fromName || task.fromEmail}</span>
                  {task.status === 'rejected' && task.rejectionReason && (
                    <span className='block truncate line-through'>
                      {formatRejectionReason(task.rejectionReason)}
                    </span>
                  )}
                  {task.status === 'failed' && task.errorMessage && (
                    <span className='block truncate text-[var(--text-error)]'>
                      {task.errorMessage}
                    </span>
                  )}
                  {task.status === 'completed' && task.resultSummary && (
                    <span className='block truncate'>{task.resultSummary}</span>
                  )}
                  {task.status !== 'completed' &&
                    task.status !== 'failed' &&
                    task.status !== 'rejected' &&
                    task.bodyPreview && <span className='block truncate'>{task.bodyPreview}</span>}
                </>
              ),
              textMetadata: (
                <>
                  {task.hasAttachments && (
                    <Paperclip aria-label='Has attachments' className='size-[14px] shrink-0' />
                  )}
                  <span className='whitespace-nowrap'>{formatRelativeTime(task.createdAt)}</span>
                  <Badge variant={statusBadge.variant} size='sm'>
                    {task.status === 'processing' && (
                      <span className='mr-1 inline-block size-[6px] animate-pulse rounded-full bg-[var(--badge-amber-text)]' />
                    )}
                    {statusBadge.label}
                  </Badge>
                </>
              ),
            }

            return chatHref ? (
              <ActivityRow
                key={task.id}
                {...row}
                render={<Link href={chatHref} prefetch={false} />}
              />
            ) : (
              <ActivityRow key={task.id} {...row} readOnly />
            )
          })}
        </SettingsList>
      )}
    </>
  )
}

function formatRejectionReason(reason: string): string {
  switch (reason) {
    case 'sender_not_allowed':
      return 'Sender not allowed'
    case 'automated_sender':
      return 'Automated sender'
    case 'rate_limit_exceeded':
      return 'Rate limit exceeded'
    case 'not_entitled':
      return 'Plan no longer includes Sim Mailer'
    default:
      return reason
  }
}
