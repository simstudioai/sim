'use client'

import { type KeyboardEvent, useEffect, useId, useState } from 'react'
import {
  bindHorizontalWheelScroll,
  Button,
  Chip,
  chipIconSlotClass,
  ChipLink,
  chipVariants,
  cn,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeXClass,
  Section,
  useScrollEdges,
} from '@sim/emcn'
import { MessageSquareText, X } from '@sim/emcn/icons'
import { QueryLoadError } from '@/components/resource-states'
import { toastError } from '@/lib/api/client/error-toast'
import { isRefusedReadError, readableData } from '@/lib/api/client/errors'
import type { ViewedSearchSource } from '@/lib/api/contracts/knowledge/search-history'
import { matchesKey } from '@/lib/core/utils/keyboard'
import { organizationChatHref } from '@/app/o/[organizationId]/components/organization-sidebar/hooks'
import { canUseOrganizationChats } from '@/app/o/[organizationId]/home/home-redirect'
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
/** Marks each chip's one focus target, in row order, for the row's arrow keys. */
const RECENT_CHIP_SELECTOR = '[data-recent-chip]'

/** A source as the history returns it: when it was last opened. */
type VisitedSource = ViewedSearchSource & { viewedAt: string }

/** One chip's sources: the newest, and every message from the same place. */
interface RecentSource {
  source: VisitedSource
  label: string
  urls: string[]
}

/** Chat connectors title each message by its channel or space, so a title names a place. */
const PLACE_TITLED_CONNECTORS = new Set(['slack', 'discord', 'microsoft_teams', 'google_chat'])

/**
 * The history keeps sources newest first, one per address. Messages from one channel are one chip
 * at its latest visit; any other document keeps its own chip, even when its title matches another.
 */
function groupSources(sources: readonly VisitedSource[]): RecentSource[] {
  const groups = new Map<string, RecentSource>()
  for (const source of sources) {
    const label = sourceLabel(source)
    const key =
      source.connectorType && PLACE_TITLED_CONNECTORS.has(source.connectorType)
        ? `${source.connectorType}\0${label.toLowerCase()}`
        : source.url
    const existing = groups.get(key)
    if (existing) existing.urls.push(source.url)
    else groups.set(key, { source, label, urls: [source.url] })
  }
  return [...groups.values()]
}

interface RecentSourceLinkProps {
  recent: RecentSource
  /** `_top` opens the document in place of the Chrome new tab; a modified click still opens a tab. */
  target: '_blank' | '_top'
  /** The hidden line that tells a screen reader Delete takes the document off. */
  removeHintId: string
  onRemove: () => void
}

/** A document chip whose mark turns into the × that takes it off Recents. */
function RecentSourceLink({ recent, target, removeHintId, onRemove }: RecentSourceLinkProps) {
  const navigate = useSourceNavigation(recent.source)
  return (
    <span className={cn('group/recent relative inline-flex', RECENT_CLASS)}>
      <a
        href={recent.source.url}
        target={target}
        data-recent-chip
        aria-keyshortcuts='Delete'
        aria-describedby={removeHintId}
        rel='noopener noreferrer'
        onClick={navigate}
        onAuxClick={navigate}
        className={cn(chipVariants({ leading: true }), 'max-w-full')}
      >
        <span
          className={cn(
            chipIconSlotClass,
            'group-focus-within/recent:invisible group-hover/recent:invisible pointer-coarse:invisible'
          )}
        >
          <SourceIcon source={recent.source} />
        </span>
        <OverflowText label={recent.label} className='text-sm text-[var(--text-primary)]' />
      </a>
      <Button
        variant='quiet'
        size='icon-sm'
        aria-label={`Remove ${recent.label} from Recents`}
        tabIndex={-1}
        onClick={onRemove}
        className='absolute top-1/2 left-1 -translate-y-1/2 opacity-0 group-focus-within/recent:opacity-100 group-hover/recent:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100'
      >
        <X aria-hidden className='size-3.5' />
      </Button>
    </span>
  )
}

type Recent =
  | { kind: 'source'; at: number; recent: RecentSource }
  | { kind: 'chat'; at: number; chat: MothershipChatMetadata }

interface HomeRecentsProps {
  /** Lists this workspace's chats; without it, the viewer's chats in the organization. */
  workspaceId?: string
  /**
   * The Chrome new tab, where Recents open in place: a chat through `onOpenChat`, a document in the
   * tab. Without it a chat is a link and a document opens a new tab.
   */
  newTab?: { onOpenChat: (chatId: string) => void }
}

/**
 * Recents, as a browser's new tab shows them: what the viewer last worked on, newest first, in one
 * scrolling row under the composer. That is the documents they opened from Search, where they can
 * search the organization, and their chats. Hovering a document's mark turns it into the × that
 * takes it off. Its header holds the place until both reads settle, so the empty line never
 * flashes and nothing below it moves; a failed read raises its notice over what the other loaded.
 */
export function HomeRecents({ workspaceId, newTab }: HomeRecentsProps) {
  const organization = useOptionalOrganizationContext()
  const organizationId = organization?.organization.id
  const userId = organization?.viewer.userId
  const searchOrganizationId = organization?.searchAccess.memberScoped ? organizationId : undefined
  const history = useSearchHistory(searchOrganizationId, userId)
  const remove = useRemoveSearchHistorySources(searchOrganizationId, userId)
  const workspaceChats = useMothershipChats(workspaceId, { enabled: Boolean(workspaceId) })
  // A member without organization chats still sees the Search documents they opened.
  const chatsEnabled =
    Boolean(workspaceId) || Boolean(organization && canUseOrganizationChats(organization))
  const organizationChats = useOrganizationMothershipChats(organizationId ?? '', 'active', {
    enabled: !workspaceId && chatsEnabled,
  })
  const chats = workspaceId ? workspaceChats : organizationChats
  const removeHintId = useId()
  // The row mounts only once the reads settle, so the fade watches the element itself, not a ref
  // that was still empty when the hook first ran.
  const [row, setRow] = useState<HTMLDivElement | null>(null)
  const edges = useScrollEdges(row, { axis: 'x' })
  useEffect(() => (row ? bindHorizontalWheelScroll(row) : undefined), [row])
  const reads = [...(searchOrganizationId ? [history] : []), ...(chatsEnabled ? [chats] : [])]
  // Recents keeps its place from the first paint, its row blank until both reads settle, so the
  // sections under it never move.
  if (reads.some((query) => query.isPending)) {
    return (
      <Section label='Recents' empty={null}>
        <div aria-hidden className='h-7.5 max-md:pointer-coarse:h-11' />
      </Section>
    )
  }
  const failed = reads.find((query) => query.error && !isRefusedReadError(query.error))
  // Each read stands on its own: one that fails or is refused drops only its own items, and a
  // refused revalidation drops its cached data too, since access may have been revoked.
  const sources = (searchOrganizationId && readableData(history)?.sources) || []
  const chatList = (chatsEnabled && readableData(chats)) || []
  const recents: Recent[] = [
    ...groupSources(sources).map((recent): Recent => ({
      kind: 'source',
      at: Date.parse(recent.source.viewedAt),
      recent,
    })),
    ...chatList.map((chat): Recent => ({
      kind: 'chat',
      at: chat.updatedAt.getTime(),
      chat,
    })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, RECENTS_LIMIT)
  const chatHref = (chat: MothershipChatMetadata) => {
    if (workspaceId)
      return `/workspace/${encodeURIComponent(workspaceId)}/chat/${encodeURIComponent(chat.id)}`
    return organizationChatHref(organizationId ?? '', chat)
  }
  const removeRecent = (recent: RecentSource) =>
    remove.mutate(recent.urls, {
      onError: (error) => toastError("Couldn't remove from Recents", error),
    })
  // The row is one Tab stop per chip: arrows move along it, and Delete takes a document off.
  const handleRowKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const chips = [...event.currentTarget.querySelectorAll<HTMLElement>(RECENT_CHIP_SELECTOR)]
    const index = chips.findIndex((chip) => chip === event.target)
    if (index === -1) return
    if (matchesKey(event, 'ArrowLeft') || matchesKey(event, 'ArrowRight')) {
      event.preventDefault()
      chips[matchesKey(event, 'ArrowRight') ? index + 1 : index - 1]?.focus()
      return
    }
    const focused = recents[index]
    if (
      focused?.kind === 'source' &&
      (matchesKey(event, 'Delete') || matchesKey(event, 'Backspace'))
    ) {
      event.preventDefault()
      // A held key repeats on the chip focus moved to; one press removes one document.
      if (event.repeat) return
      const neighbor = chips[index + 1] ?? chips[index - 1]
      neighbor?.focus()
      removeRecent(focused.recent)
    }
  }
  return (
    <Section label='Recents' empty='No recents yet'>
      {failed && <QueryLoadError query={failed} fallback="Couldn't load recents" />}
      {recents.length > 0 && (
        <div
          ref={setRow}
          role='group'
          aria-label='Recents'
          className={cn('flex scrollbar-none gap-0.5 overflow-x-auto pl-0.5', scrollFadeXClass)}
          onKeyDown={handleRowKeyDown}
          {...scrollFadeAttributes(edges)}
        >
          <span id={removeHintId} hidden>
            Press Delete to remove from Recents
          </span>
          {recents.map((recent) =>
            recent.kind === 'source' ? (
              <RecentSourceLink
                key={`source:${recent.recent.source.url}`}
                recent={recent.recent}
                target={newTab ? '_top' : '_blank'}
                removeHintId={removeHintId}
                onRemove={() => removeRecent(recent.recent)}
              />
            ) : newTab ? (
              <Chip
                key={`chat:${recent.chat.id}`}
                leftIcon={MessageSquareText}
                className={RECENT_CLASS}
                data-recent-chip
                onClick={() => newTab.onOpenChat(recent.chat.id)}
              >
                {recent.chat.name}
              </Chip>
            ) : (
              <ChipLink
                key={`chat:${recent.chat.id}`}
                href={chatHref(recent.chat)}
                leftIcon={MessageSquareText}
                className={RECENT_CLASS}
                data-recent-chip
              >
                {recent.chat.name}
              </ChipLink>
            )
          )}
        </div>
      )}
    </Section>
  )
}
