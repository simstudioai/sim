'use client'

import { useMemo } from 'react'
import { ActivityRow, OverflowText } from '@sim/emcn'
import { Paperclip } from '@sim/emcn/icons'
import { formatRelativeTime } from '@sim/utils/formatting'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsListPagination } from '@/components/settings/settings-list-pagination'
import { isBlockingQueryError, readableData } from '@/lib/api/client/errors'
import {
  StatusText,
  type StatusTone,
} from '@/app/workspace/[workspaceId]/components/resource/components/status-text'
import {
  inboxTaskParsers,
  inboxTaskUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/components/inbox/search-params'
import { useInboxConfig, useInboxTasks } from '@/hooks/queries/inbox'

const TASK_STATUS: Record<string, { label: string; tone: StatusTone }> = {
  received: { label: 'Received', tone: 'settled' },
  processing: { label: 'Processing', tone: 'active' },
  completed: { label: 'Completed', tone: 'settled' },
  failed: { label: 'Failed', tone: 'failed' },
  rejected: { label: 'Rejected', tone: 'settled' },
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
  const { isLoading, error } = tasksQuery
  const loadBlocked = isBlockingQueryError(tasksQuery)
  const tasksData = readableData(tasksQuery)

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
        <QueryLoadError query={tasksQuery} fallback="Couldn't load email tasks" />
      )}
      {tasksData && (
        <SettingsList
          title='Tasks'
          empty={
            isFiltered
              ? 'No matching tasks'
              : config?.address
                ? `No email tasks yet. Email ${config.address} to start one`
                : 'No email tasks yet'
          }
        >
          {filteredTasks.map((task) => {
            const status = TASK_STATUS[task.status] || TASK_STATUS.received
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
                  <StatusText tone={status.tone}>{status.label}</StatusText>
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
        <SettingsListPagination {...tasksQuery} fallback="Couldn't load more email tasks" />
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
