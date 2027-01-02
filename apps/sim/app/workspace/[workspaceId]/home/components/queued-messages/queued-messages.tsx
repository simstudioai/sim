'use client'

import { useCallback, useRef, useState } from 'react'
import {
  Button,
  chipActiveSurfaceClass,
  chipHoverSurfaceClass,
  cn,
  DisclosureChevron,
  focusRingClass,
} from '@sim/emcn'
import { ArrowUp, Paperclip, Pencil, Trash, X } from '@sim/emcn/icons'
import { UserMessageContent } from '@/app/workspace/[workspaceId]/home/components/user-message-content'
import type { QueuedMessage } from '@/app/workspace/[workspaceId]/home/types'
import type { QueuedMothershipMessage } from '@/stores/mothership-queue/types'

const NARROW_WIDTH_PX = 320

/** Why a queued message is not going out with the rest, shown under it. */
function queuedStatus(
  message: Pick<QueuedMothershipMessage, 'hold' | 'retry'>
): { label: string; isError: boolean } | null {
  switch (message.hold) {
    case 'refused':
      return { label: 'Not delivered', isError: true }
    case 'user':
      return { label: 'Not sent', isError: false }
    case 'online':
      return { label: 'Sends when back online', isError: false }
  }
  return message.retry ? { label: 'Retries automatically', isError: false } : null
}

interface QueuedMessagesProps {
  /** `hold` and `retry` say why a message waits: refused, left for the user, offline, or retrying. */
  messageQueue: Array<QueuedMessage & Pick<QueuedMothershipMessage, 'hold' | 'retry'>>
  editingQueuedId: string | null
  dispatchingHeadId: string | null
  onRemove: (id: string) => void
  onSendNow: (id: string) => Promise<void>
  onEdit: (id: string) => void
  onCancelEdit: () => void
}

export function QueuedMessages({
  messageQueue,
  editingQueuedId,
  dispatchingHeadId,
  onRemove,
  onSendNow,
  onEdit,
  onCancelEdit,
}: QueuedMessagesProps) {
  const [isExpanded, setIsExpanded] = useState(true)
  const [isNarrow, setIsNarrow] = useState(false)
  const roRef = useRef<ResizeObserver | null>(null)

  const containerRef = useCallback((el: HTMLDivElement | null) => {
    if (roRef.current) {
      roRef.current.disconnect()
      roRef.current = null
    }
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      setIsNarrow(entries[0].contentRect.width < NARROW_WIDTH_PX)
    })
    ro.observe(el)
    roRef.current = ro
  }, [])

  if (messageQueue.length === 0) return null

  return (
    <div
      ref={containerRef}
      className='mx-3.5 -mb-3 overflow-hidden rounded-t-composer border border-b-0 border-[var(--border)] bg-[var(--bg)] pb-3'
    >
      <button
        type='button'
        aria-expanded={isExpanded}
        onClick={() => setIsExpanded(!isExpanded)}
        className={cn(
          'flex w-full items-center gap-2 px-3.5 py-1.5 transition-colors',
          chipHoverSurfaceClass,
          focusRingClass
        )}
      >
        <span className='text-caption leading-4.5 text-[var(--text-muted)]'>
          {messageQueue.length} queued
        </span>
        <DisclosureChevron expanded={isExpanded} />
      </button>

      {isExpanded && (
        <div>
          {messageQueue.map((msg) => {
            const isEditing = msg.id === editingQueuedId
            const isDispatching = msg.id === dispatchingHeadId
            const editBlocked = isDispatching || msg.admissionUnknown === true
            const editBlockedReason = isDispatching
              ? 'Sending now'
              : 'May already be sent. Editing could send it twice'
            const status = queuedStatus(msg)
            return (
              <div
                key={msg.id}
                className={cn(
                  'flex items-center gap-2 py-1.5 pr-2 pl-3.5 transition-colors',
                  isEditing ? chipActiveSurfaceClass : chipHoverSurfaceClass
                )}
              >
                <div className='flex size-4 shrink-0 items-center justify-center'>
                  <div
                    className={cn(
                      'size-2 rounded-full border border-[var(--border)]',
                      isEditing && 'border-dashed'
                    )}
                  />
                </div>

                <div className='min-w-0 flex-1 overflow-hidden'>
                  <UserMessageContent content={msg.content} contexts={msg.contexts} compact />
                  {status && (
                    <span
                      className={cn(
                        'block text-caption leading-4.5',
                        status.isError ? 'text-[var(--text-error)]' : 'text-[var(--text-muted)]'
                      )}
                    >
                      {status.label}
                    </span>
                  )}
                </div>

                {msg.fileAttachments && msg.fileAttachments.length > 0 && (
                  <span className='inline-flex h-6 max-w-[40%] min-w-0 shrink items-center gap-1 rounded-lg bg-[var(--surface-tint)] px-2 text-caption leading-4.5 text-[var(--text-primary)]'>
                    <Paperclip className='size-3.5 shrink-0 text-[var(--text-icon)]' />
                    {isNarrow ? (
                      <span className='shrink-0 text-[var(--text-muted)]'>
                        {msg.fileAttachments.length}
                      </span>
                    ) : (
                      <>
                        <span className='truncate'>{msg.fileAttachments[0].filename}</span>
                        {msg.fileAttachments.length > 1 && (
                          <span className='shrink-0 text-[var(--text-muted)]'>
                            +{msg.fileAttachments.length - 1}
                          </span>
                        )}
                      </>
                    )}
                  </span>
                )}

                <div className='flex shrink-0 items-center gap-0.5'>
                  {isEditing ? (
                    <Button
                      variant='quiet'
                      size='icon-sm'
                      aria-label='Cancel edit'
                      onClick={(e) => {
                        e.stopPropagation()
                        onCancelEdit()
                      }}
                    >
                      <X className='size-3.5' />
                    </Button>
                  ) : (
                    <>
                      <Button
                        variant='quiet'
                        size='icon-sm'
                        aria-label='Edit queued message'
                        disabled={editBlocked}
                        disabledReason={editBlockedReason}
                        onClick={(e) => {
                          e.stopPropagation()
                          onEdit(msg.id)
                        }}
                      >
                        <Pencil className='size-3.5' />
                      </Button>
                      <Button
                        variant='quiet'
                        size='icon-sm'
                        aria-label='Send now'
                        disabled={isDispatching}
                        disabledReason='Sending now'
                        onClick={(e) => {
                          e.stopPropagation()
                          void onSendNow(msg.id)
                        }}
                      >
                        <ArrowUp className='size-3.5' />
                      </Button>
                      <Button
                        variant='quiet'
                        size='icon-sm'
                        aria-label='Remove from queue'
                        onClick={(e) => {
                          e.stopPropagation()
                          onRemove(msg.id)
                        }}
                      >
                        <Trash className='size-3.5' />
                      </Button>
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
