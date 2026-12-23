'use client'

import { useRef } from 'react'
import {
  Chip,
  chipIconSlotClass,
  ChipLink,
  chipVariants,
  cn,
  focusRingClass,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeXClass,
  Section,
  useScrollEdges,
} from '@sim/emcn'
import { MessageSquareText, X } from '@sim/emcn/icons'
import { externalLinkHostname } from '@/components/chat/source-link'
import { ResourceLoadError } from '@/components/resource-states'
import { toastError } from '@/lib/api/client/error-toast'
import { readableData } from '@/lib/api/client/errors'
import type { ViewedSearchSource } from '@/lib/api/contracts/knowledge/search-history'
import { organizationRoutes } from '@/lib/navigation/paths'
import { useOptionalOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import {
  SourceIcon,
  sourceLabel,
} from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-chip'
import { useSourceNavigation } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'
import {
  type MothershipChatMetadata,
  useMothershipChats,
  useOrganizationMothershipChats,
} from '@/hooks/queries/mothership-chats'
import { useRemoveSearchHistorySources, useSearchHistory } from '@/hooks/queries/search-history'

const RECENTS_LIMIT = 10
const RECENT_CLASS = 'max-w-60 shrink-0'

/** One chip's sources: the newest, and every address that reads the same from the same place. */
interface RecentSource {
  source: ViewedSearchSource
  label: string
  urls: string[]
}

/**
 * The history keeps sources newest first, one per address. Sources that would read the same from
 * the same place, such as several messages in one channel, are one chip at its latest visit.
 */
function groupSources(sources: readonly ViewedSearchSource[]): RecentSource[] {
  const groups = new Map<string, RecentSource>()
  for (const source of sources) {
    const label = sourceLabel(source)
    const key = `${source.connectorType ?? externalLinkHostname(source.url)}\0${label.toLowerCase()}`
    const existing = groups.get(key)
    if (existing) existing.urls.push(source.url)
    else groups.set(key, { source, label, urls: [source.url] })
  }
  return [...groups.values()]
}

interface RecentSourceLinkProps {
  recent: RecentSource
  onRemove: () => void
}

/** A document chip whose mark turns into the × that takes it off Recents. */
function RecentSourceLink({ recent, onRemove }: RecentSourceLinkProps) {
  const navigate = useSourceNavigation(recent.source)
  return (
    <span className={cn('group/recent relative inline-flex', RECENT_CLASS)}>
      <a
        href={recent.source.url}
        target='_blank'
        rel='noopener noreferrer'
        onClick={navigate}
        onAuxClick={navigate}
        className={cn(chipVariants(), 'max-w-full')}
      >
        <span
          className={cn(
            chipIconSlotClass,
            'group-focus-within/recent:invisible hover-hover:group-hover/recent:invisible'
          )}
        >
          <SourceIcon source={recent.source} />
        </span>
        <OverflowText label={recent.label} className='text-sm text-[var(--text-primary)]' />
      </a>
      <button
        type='button'
        aria-label={`Remove ${recent.label} from Recents`}
        onClick={onRemove}
        className={cn(
          'absolute top-1/2 left-2 flex size-4 -translate-y-1/2 items-center justify-center rounded-sm text-[var(--text-icon)] opacity-0 group-focus-within/recent:opacity-100 hover:text-[var(--text-primary)] focus-visible:opacity-100 hover-hover:group-hover/recent:opacity-100',
          focusRingClass
        )}
      >
        <X aria-hidden className='size-3.5' />
      </button>
    </span>
  )
}

type Recent =
  | { kind: 'source'; at: number; recent: RecentSource }
  | { kind: 'chat'; at: number; chat: MothershipChatMetadata }

interface HomeRecentsProps {
  /** Lists this workspace's chats; without it, the viewer's chats in the organization. */
  workspaceId?: string
  /** Opens a chat in place, as the Chrome new tab does; without it a chat is a link. */
  onOpenChat?: (chatId: string) => void
}

/**
 * Recents, as a browser's new tab shows them: what the viewer last worked on, newest first, in one
 * scrolling row under the composer. That is the documents they opened from Search, where they can
 * search the organization, and their chats. Hovering a document's mark turns it into the × that
 * takes it off. Nothing shows until both reads settle, so the empty line never flashes.
 */
export function HomeRecents({ workspaceId, onOpenChat }: HomeRecentsProps) {
  const organization = useOptionalOrganizationContext()
  const organizationId = organization?.organization.id
  const userId = organization?.viewer.userId
  const searchOrganizationId = organization?.searchAccess.memberScoped ? organizationId : undefined
  const history = useSearchHistory(searchOrganizationId, userId)
  const remove = useRemoveSearchHistorySources(searchOrganizationId, userId)
  const workspaceChats = useMothershipChats(workspaceId, { enabled: Boolean(workspaceId) })
  const organizationChats = useOrganizationMothershipChats(organizationId ?? '', 'active', {
    enabled: !workspaceId && Boolean(organizationId),
  })
  const chats = workspaceId ? workspaceChats : organizationChats
  const rowRef = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges(rowRef, { axis: 'x' })
  if ((searchOrganizationId && history.isPending) || chats.isPending) return null
  // A refused revalidation may mean access was revoked, so cached private history is dropped too.
  const sources = (searchOrganizationId && readableData(history)?.sources) || []
  const recents: Recent[] = [
    ...groupSources(sources).map((recent): Recent => ({
      kind: 'source',
      at: Date.parse(recent.source.viewedAt),
      recent,
    })),
    ...(readableData(chats) ?? []).map((chat): Recent => ({
      kind: 'chat',
      at: chat.updatedAt.getTime(),
      chat,
    })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, RECENTS_LIMIT)
  const failed = [searchOrganizationId ? history : null, chats].find((query) => query?.error)
  const chatHref = (chat: MothershipChatMetadata) => {
    if (workspaceId)
      return `/workspace/${encodeURIComponent(workspaceId)}/chat/${encodeURIComponent(chat.id)}`
    const routes = organizationRoutes(organizationId ?? '')
    return chat.mode === 'assistant' ? routes.searchChat(chat.id) : routes.chat(chat.id)
  }
  return (
    <div className='mt-8'>
      <Section label='Recents' empty='Nothing opened yet'>
        {failed && (
          <ResourceLoadError
            message="Couldn't load recents"
            isRetrying={failed.isFetching}
            onRetry={() => void failed.refetch()}
          />
        )}
        {recents.length > 0 && (
          <div
            ref={rowRef}
            className={cn('flex gap-0.5 overflow-x-auto', scrollFadeXClass)}
            {...scrollFadeAttributes(edges)}
          >
            {recents.map((recent) =>
              recent.kind === 'source' ? (
                <RecentSourceLink
                  key={`source:${recent.recent.source.url}`}
                  recent={recent.recent}
                  onRemove={() =>
                    remove.mutate(recent.recent.urls, {
                      onError: (error) => toastError("Couldn't remove from Recents", error),
                    })
                  }
                />
              ) : onOpenChat ? (
                <Chip
                  key={`chat:${recent.chat.id}`}
                  leftIcon={MessageSquareText}
                  className={RECENT_CLASS}
                  onClick={() => onOpenChat(recent.chat.id)}
                >
                  {recent.chat.name}
                </Chip>
              ) : (
                <ChipLink
                  key={`chat:${recent.chat.id}`}
                  href={chatHref(recent.chat)}
                  leftIcon={MessageSquareText}
                  className={RECENT_CLASS}
                >
                  {recent.chat.name}
                </ChipLink>
              )
            )}
          </div>
        )}
      </Section>
    </div>
  )
}
