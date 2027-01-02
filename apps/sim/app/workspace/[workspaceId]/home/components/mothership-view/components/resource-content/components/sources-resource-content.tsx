'use client'

import { useState } from 'react'
import { cn, scrollFadeAttributes, scrollFadeClass, Section, useScrollEdges } from '@sim/emcn'
import { useQueryClient } from '@tanstack/react-query'
import { QueryLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
import { toDisplayMessage } from '@/lib/mothership/chat/display-message'
import type { MothershipResource } from '@/lib/mothership/resources/types'
import { SourceCard } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-card'
import { collectCitedMessageSources } from '@/app/workspace/[workspaceId]/home/components/message-content/message-sources'
import { retryOlderMothershipChatMessages } from '@/app/workspace/[workspaceId]/home/hooks/use-mothership-chat-older-messages'
import { useMothershipChatHistory } from '@/hooks/queries/mothership-chats'

interface SourcesResourceContentProps {
  resource: MothershipResource
  chatId?: string
}

/** The chat already owns this evidence; opening the panel never repeats provider searches. */
export function SourcesResourceContent({ resource, chatId }: SourcesResourceContentProps) {
  // The list mounts after loading, so the fade watches the element itself, not an early-empty ref.
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const edges = useScrollEdges(scrollElement)
  const queryClient = useQueryClient()
  const history = useMothershipChatHistory(chatId)
  const address = resource.sources
  const persisted = history.data?.messages.find(
    (message) =>
      message.role === 'assistant' &&
      (message.id === address?.messageId ||
        (address?.requestId && message.requestId === address.requestId))
  )
  const message = persisted ? toDisplayMessage(persisted) : undefined
  const sources = message
    ? collectCitedMessageSources(message.contentBlocks ?? [], message.content)
    : []
  const olderFailed = !persisted && Boolean(history.data?.olderMessagesFailed)
  const failed = Boolean(history.error) || olderFailed
  if (
    sources.length === 0 &&
    (history.isPending || (!persisted && history.data?.olderCursor && !olderFailed))
  ) {
    return (
      <div className='flex h-full'>
        <LoadingStatus>Loading sources…</LoadingStatus>
      </div>
    )
  }
  return (
    <div
      ref={setScrollElement}
      className={cn('h-full overflow-y-auto px-4 py-2.5 md:px-page-inline', scrollFadeClass)}
      {...scrollFadeAttributes(edges)}
      aria-label='Cited sources'
    >
      {failed && (
        <QueryLoadError
          query={{
            error: history.error,
            isFetching: history.isFetching,
            refetch: () =>
              history.error || !chatId
                ? history.refetch()
                : retryOlderMothershipChatMessages(queryClient, chatId),
          }}
          fallback="Couldn't load sources"
        />
      )}
      <Section
        label='Sources'
        size='sm'
        bleed
        empty={failed ? null : 'No sources for this response'}
      >
        {sources.map((source) => (
          <SourceCard key={source.url} source={source} />
        ))}
      </Section>
    </div>
  )
}
