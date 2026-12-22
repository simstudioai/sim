'use client'

import { useCallback, useRef, useState } from 'react'
import { chipActiveSurfaceClass, chipHoverSurfaceClass, cn, Tooltip } from '@sim/emcn'
import { ArrowUp, ChevronDown, ChevronRight, Pencil, Trash, X } from '@sim/emcn/icons'
import { getDocumentIcon } from '@/components/icons/document-icons'
import { QUIET_TEXT_CLASS } from '@/components/ui/activity-status'
import { UserMessageContent } from '@/app/workspace/[workspaceId]/home/components/user-message-content'
import type { QueuedMessage } from '@/app/workspace/[workspaceId]/home/types'
import type { QueuedMothershipMessage } from '@/stores/mothership-queue/types'

const NARROW_WIDTH_PX = 320

/** A 24px quiet icon button holding a 14px glyph. */
const ACTION_BUTTON_CLASS =
  'flex size-6 items-center justify-center rounded-[6px] text-[var(--text-icon)] transition-colors hover-hover:bg-[var(--surface-hover)] hover-hover:text-[var(--text-primary)] max-md:pointer-coarse:size-11'

interface QueuedMessagesProps {
  messageQueue: Array<QueuedMessage & Pick<QueuedMothershipMessage, 'hold'>>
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
      className='mx-3.5 -mb-3 overflow-hidden rounded-t-[20px] border border-b-0 border-[var(--border)]/50 bg-[var(--bg)] pb-3'
    >
      <button
        type='button'
        onClick={() => setIsExpanded(!isExpanded)}
        className={cn(
          'flex w-full items-center gap-1.5 px-3.5 py-1.5 transition-colors',
          chipHoverSurfaceClass
        )}
      >
        {isExpanded ? (
          <ChevronDown className='size-[14px] text-[var(--text-icon)]' />
        ) : (
          <ChevronRight className='size-[14px] text-[var(--text-icon)]' />
        )}
        <span className={cn('text-caption leading-[18px]', QUIET_TEXT_CLASS)}>
          {messageQueue.length} Queued
        </span>
      </button>

      {isExpanded && (
        <div>
          {messageQueue.map((msg) => {
            const isEditing = msg.id === editingQueuedId
            const isDispatching = msg.id === dispatchingHeadId
            const notDelivered = msg.hold === 'refused'
            const attachments = msg.fileAttachments ?? []
            const firstAttachment = attachments[0]
            const AttachmentIcon = firstAttachment
              ? getDocumentIcon(firstAttachment.media_type, firstAttachment.filename)
              : null
            const editBlocked = isDispatching || msg.admissionUnknown === true
            const editLabel = isDispatching
              ? 'Sending now'
              : msg.admissionUnknown
                ? 'May already be sent; editing could send a second message'
                : 'Edit queued message'
            return (
              <div
                key={msg.id}
                className={cn(
                  'flex items-center gap-2 py-1 pr-2 pl-3.5 transition-colors',
                  isEditing ? chipActiveSurfaceClass : chipHoverSurfaceClass
                )}
              >
                <div className='min-w-0 flex-1 overflow-hidden'>
                  <UserMessageContent content={msg.content} contexts={msg.contexts} compact />
                  {notDelivered && (
                    <p className='text-caption leading-[18px] text-[var(--text-error)]'>
                      Not delivered
                    </p>
                  )}
                </div>

                {firstAttachment && AttachmentIcon && (
                  <span className='inline-flex h-[30px] max-w-[40%] min-w-0 shrink items-center gap-1.5 px-2 text-sm text-[var(--text-primary)]'>
                    <AttachmentIcon className='size-[16px] shrink-0 text-[var(--text-icon)]' />
                    {isNarrow ? (
                      <span className={cn('shrink-0', QUIET_TEXT_CLASS)}>{attachments.length}</span>
                    ) : (
                      <>
                        <span className='truncate'>{firstAttachment.filename}</span>
                        {attachments.length > 1 && (
                          <span className={cn('shrink-0', QUIET_TEXT_CLASS)}>
                            +{attachments.length - 1}
                          </span>
                        )}
                      </>
                    )}
                  </span>
                )}

                <div className='flex shrink-0 items-center gap-0.5'>
                  {isEditing ? (
                    <Tooltip.Root>
                      <Tooltip.Trigger asChild>
                        <button
                          aria-label='Cancel edit'
                          type='button'
                          onClick={(e) => {
                            e.stopPropagation()
                            onCancelEdit()
                          }}
                          className={ACTION_BUTTON_CLASS}
                        >
                          <X className='size-[14px]' />
                        </button>
                      </Tooltip.Trigger>
                      <Tooltip.Content side='top' sideOffset={4}>
                        Cancel edit
                      </Tooltip.Content>
                    </Tooltip.Root>
                  ) : (
                    <>
                      <Tooltip.Root>
                        <Tooltip.Trigger asChild>
                          {/* aria-disabled, not disabled: a disabled button gets no hover or
                              focus, so the tooltip saying why could never open. */}
                          <button
                            aria-label={editLabel}
                            aria-disabled={editBlocked}
                            type='button'
                            onClick={(e) => {
                              e.stopPropagation()
                              if (editBlocked) return
                              onEdit(msg.id)
                            }}
                            className={cn(
                              ACTION_BUTTON_CLASS,
                              'aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:hover-hover:bg-transparent aria-disabled:hover-hover:text-[var(--text-icon)]'
                            )}
                          >
                            <Pencil className='size-[14px]' />
                          </button>
                        </Tooltip.Trigger>
                        <Tooltip.Content side='top' sideOffset={4}>
                          {editLabel}
                        </Tooltip.Content>
                      </Tooltip.Root>

                      <Tooltip.Root>
                        <Tooltip.Trigger asChild>
                          <button
                            aria-label='Send now'
                            type='button'
                            disabled={isDispatching}
                            onClick={(e) => {
                              e.stopPropagation()
                              void onSendNow(msg.id)
                            }}
                            className={cn(
                              ACTION_BUTTON_CLASS,
                              'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover-hover:bg-transparent disabled:hover-hover:text-[var(--text-icon)]'
                            )}
                          >
                            <ArrowUp className='size-[14px]' />
                          </button>
                        </Tooltip.Trigger>
                        <Tooltip.Content side='top' sideOffset={4}>
                          Send now
                        </Tooltip.Content>
                      </Tooltip.Root>

                      <Tooltip.Root>
                        <Tooltip.Trigger asChild>
                          <button
                            aria-label='Remove from queue'
                            type='button'
                            onClick={(e) => {
                              e.stopPropagation()
                              onRemove(msg.id)
                            }}
                            className={ACTION_BUTTON_CLASS}
                          >
                            <Trash className='size-[14px]' />
                          </button>
                        </Tooltip.Trigger>
                        <Tooltip.Content side='top' sideOffset={4}>
                          Remove from queue
                        </Tooltip.Content>
                      </Tooltip.Root>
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
