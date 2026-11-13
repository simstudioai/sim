'use client'

import { MessageComposer } from '@/app/(product)/_components/composer/message-composer'
import { useComposerHost } from '@/app/(product)/_components/session/composer-host'
import type { HomeData } from '@/app/(product)/_lib/data/models/home'
import type { HomeMode } from '@/app/(product)/_lib/data/models/shell'

interface HomeComposerProps {
  inventory?: HomeData['composerInventory']
  mode: HomeMode
}

const PLACEHOLDERS: Record<HomeMode, string> = {
  Build: 'Ask about your business, or give Sim something to do…',
  Research: 'Ask about your company’s knowledge…',
  Search: 'Search your company’s knowledge…',
}

/**
 * Home's composer. Build hands the draft to a new agent chat, Research to a new Assistant chat on
 * Search, and Search opens Search's link results for the query (docs/platform-brief.md L279).
 */
export function HomeComposer({ inventory, mode }: HomeComposerProps) {
  const host = useComposerHost()
  const startChat = host.useStartChat()
  const startResearch = host.useStartResearch()
  const startSearch = host.useStartSearch()
  const composer = host.useComposer({
    ...inventory,
    draftKey: 'home',
    requestMode: mode === 'Build' ? 'agent' : 'assistant',
  })
  return (
    <MessageComposer
      composer={composer}
      focusTarget='home'
      placeholder={PLACEHOLDERS[mode]}
      onSubmit={(draft) => {
        if (mode === 'Search' && startSearch) {
          if (!draft.text) return false
          startSearch(draft.text)
          return undefined
        }
        if (mode === 'Research' && startResearch) return startResearch(draft)
        return startChat(draft)
      }}
    />
  )
}
