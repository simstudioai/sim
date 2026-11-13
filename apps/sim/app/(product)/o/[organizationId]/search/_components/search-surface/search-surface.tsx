'use client'

import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'
import { FailureNotice } from '@sim/emcn/status'
import { RecentItems } from '@sim/emcn-platform/recent-items'
import { ChatFrame } from '@/app/(product)/_components/chat/conversation/chat-frame'
import { LiveChat } from '@/app/(product)/_components/chat/live/live-chat'
import { MessageComposer } from '@/app/(product)/_components/composer/message-composer'
import { SearchResults } from '@/app/(product)/_components/search/search-results'
import type { OpenedChat } from '@/app/(product)/_lib/data/chat'
import { useLiveComposer } from '@/app/(product)/_lib/data/chat-composer'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { useSearchSurface } from '@/app/(product)/_lib/data/search'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import styles from '@/app/(product)/o/[organizationId]/search/_components/search-surface/search-surface.module.css'

interface SearchSurfaceProps {
  /** The Assistant chat its route's gate opened; absent on Search and a new conversation. */
  chat?: OpenedChat
}

/**
 * Search and its Assistant, each as a chat (docs/platform-brief.md L279, L493): the Assistant is a
 * chat like any other, and a search is a chat titled by its query whose thread is the links it found,
 * as activity rows. Home's Research and Search segments lead here; there is no switch on the page.
 */
export function SearchSurface({ chat }: SearchSurfaceProps) {
  const surface = useSearchSurface(chat?.id)
  const scope = useSurfaceScope()
  const { mode, query, assistantAvailable, history } = surface
  const composer = useLiveComposer({ draftKey: 'search-query', requestMode: 'assistant' })
  return (
    <main className={styles.surface}>
      {/* The conversation stays mounted under Search so a running turn keeps streaming. */}
      {assistantAvailable && (mode === 'assistant' || surface.assistantStarted) && (
        <div className={styles.assistant} hidden={mode !== 'assistant'}>
          <LiveChat
            key={surface.conversationInstance}
            chat={chat}
            destination='assistant'
            chatPath={(id) => surfaceHref(scope, `/search/chat/${id}`)}
            searchView={mode}
            summaryRequest={surface.pendingSummary}
            onSummaryConsumed={surface.consumeSummary}
          />
        </div>
      )}
      {mode === 'search' && (
        <ChatFrame
          title={query || 'Search'}
          composer={
            <MessageComposer
              composer={composer}
              placeholder='Search your company’s knowledge…'
              onSubmit={(draft) => {
                if (!draft.text) return false
                surface.submit(draft.text)
                return undefined
              }}
              onStop={surface.searching ? surface.stop : undefined}
            />
          }
        >
          {query || surface.filtered ? (
            <SearchResults results={surface.results} />
          ) : history.status === 'error' ? (
            <FailureNotice message='Your history could not load.' onRetry={history.retry} />
          ) : history.status === 'loading' ? null : !history.sources.length &&
            !history.queries.length ? (
            <EmptyState title='No search history yet' />
          ) : (
            <section className={styles.history} aria-label='Search history'>
              {history.sources.length > 0 && (
                <RecentItems
                  label='Recently viewed'
                  items={history.sources}
                  onSelect={history.openSource}
                />
              )}
              {history.queries.length > 0 && (
                <RecentItems
                  label='Recent searches'
                  items={history.queries}
                  onSelect={surface.submit}
                />
              )}
              <Button disabled={history.clearing} onClick={() => void history.clear()}>
                Clear history
              </Button>
            </section>
          )}
        </ChatFrame>
      )}
    </main>
  )
}
