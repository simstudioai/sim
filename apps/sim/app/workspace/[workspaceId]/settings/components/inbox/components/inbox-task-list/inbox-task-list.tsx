'use client'

import { useMemo } from 'react'
import { ActivityRow, Badge, EmptyLine, OverflowText } from '@sim/emcn'
import { Paperclip } from '@sim/emcn/icons'
import { formatRelativeTime } from '@sim/utils/formatting'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { QueryLoadError } from '@/components/resource-states'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import {
  inboxTaskParsers,
  inboxTaskUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/components/inbox/search-params'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { useInboxConfig, useInboxTasks } from '@/hooks/queries/inbox'

const STATUS_BADGES: Record<
  string,
  { label: string; variant: 'gray' | 'amber' | 'green' | 'red' }
> = {
  received: { label: 'Received', variant: 'gray' },
  processing: { label: 'Processing', variant: 'amber' },
  completed: { label: 'Completed', variant: 'green' },
  failed: { label: 'Failed', variant: 'red' },
  rejected: { label: 'Rejected', variant: 'gray' },
}

export function InboxTaskList() {
  const params = useParams()
  const workspaceId = params.workspaceId as string

  const [{ status: statusFilter, search: searchTerm }] = useQueryStates(
    inboxTaskParsers,
    inboxTaskUrlKeys
  )

  const { data: config } = useInboxConfig(workspaceId)
  const tasksQuery = useInboxTasks(workspaceId, { status: statusFilter })
  const { isLoading, error, isFetching, refetch } = tasksQuery
  const loadBlocked = isBlockingQueryError(tasksQuery)
  const tasksData = loadBlocked ? undefined : tasksQuery.data

  const filteredTasks = useMemo(() => {
    const tasks = tasksData?.pages.flatMap((page) => page.tasks) ?? []
    const term = searchTerm.trim().toLowerCase()
    if (!term) return tasks
    return tasks.filter(
      (t) =>
        t.subject?.toLowerCase().includes(term) ||
        t.fromEmail?.toLowerCase().includes(term) ||
        t.bodyPreview?.toLowerCase().includes(term)
    )
  }, [tasksData, searchTerm])
  const isFiltered = searchTerm.trim() !== '' || statusFilter !== 'all'

  if (isLoading) return null

  return (
    <>
      {error && (loadBlocked || !tasksQuery.isFetchNextPageError) && (
        <QueryLoadError
          query={{ error, isFetching, refetch }}
          fallback="Couldn't load email tasks"
        />
      )}
      {!tasksData ? null : filteredTasks.length === 0 && isFiltered ? (
        <EmptyLine>No matching tasks</EmptyLine>
      ) : (
        <SettingsList
          title='Tasks'
          empty={
            config?.address
              ? `No email tasks yet; email ${config.address} to start one`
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
              title: task.subject,
              detail: (
                <>
                  <OverflowText label={task.fromName || task.fromEmail} className='block' />
                  {task.status === 'rejected' && task.rejectionReason && (
                    <OverflowText
                      label={formatRejectionReason(task.rejectionReason)}
                      className='block line-through'
                    />
                  )}
                  {task.status === 'failed' && task.errorMessage && (
                    <OverflowText
                      label={task.errorMessage}
                      className='block text-[var(--text-error)]'
                    />
                  )}
                  {task.status === 'completed' && task.resultSummary && (
                    <OverflowText label={task.resultSummary} className='block' />
                  )}
                  {task.status !== 'completed' &&
                    task.status !== 'failed' &&
                    task.status !== 'rejected' &&
                    task.bodyPreview && <OverflowText label={task.bodyPreview} className='block' />}
                </>
              ),
              textMetadata: (
                <>
                  {task.hasAttachments && (
                    <Paperclip aria-label='Has attachments' className='size-3.5 shrink-0' />
                  )}
                  <span className='whitespace-nowrap'>{formatRelativeTime(task.createdAt)}</span>
                  <Badge variant={statusBadge.variant} dot={task.status === 'processing'}>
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
      {tasksData && (
        <SettingsListPagination
          hasNextPage={tasksQuery.hasNextPage}
          isFetchingNextPage={tasksQuery.isFetchingNextPage}
          isFetchNextPageError={tasksQuery.isFetchNextPageError}
          error={error}
          fetchNextPage={tasksQuery.fetchNextPage}
          fallback="Couldn't load more email tasks"
        />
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
