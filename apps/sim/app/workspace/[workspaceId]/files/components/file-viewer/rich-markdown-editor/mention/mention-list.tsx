import { forwardRef, useImperativeHandle, useMemo, useRef, useSyncExternalStore } from 'react'
import type { Editor } from '@tiptap/core'
import { UserAvatar } from '@/app/workspace/[workspaceId]/components/user-avatar/user-avatar'
import { SuggestionList } from '../menus/suggestion-list'
import {
  type SuggestionKeyDownHandler,
  useSuggestionKeyboard,
} from '../menus/use-suggestion-keyboard'
import type { MentionMenuData, MentionStore } from './mention-store'
import type { MentionItem } from './types'

/**
 * Whether `item` belongs under the typed `query` (lowercased, trimmed): its label contains it, or
 * it is one of the server's ranked matches for exactly that query (`matchedQuery`).
 */
export function mentionItemMatches(item: MentionItem, query: string): boolean {
  return item.matchedQuery?.toLowerCase() === query || item.label.toLowerCase().includes(query)
}

/**
 * What the menu says with nothing to list: still loading while it has no data yet or its file
 * search is settling — the other families alone can fill it, so an empty match is not yet
 * "no results" until the files answering the query have landed.
 */
export function mentionEmptyLabel(menu: MentionMenuData): string {
  return menu.items.length === 0 || menu.filesPending ? 'Loading…' : 'No results'
}

export type MentionListHandle = SuggestionKeyDownHandler

interface MentionListProps {
  /** The text typed after `@`, used to filter. */
  query: string
  /** Inserts the chosen mention (wired to the suggestion `command`). */
  command: (item: MentionItem) => void
  /** Live data source the host keeps populated. */
  store: MentionStore
  /** The editor, wired as the ARIA combobox while the menu is open. */
  editor: Editor
}

/** Per-group cap so a large workspace can't flood the *unfiltered* menu; an active query is exempt so
 * search reaches every match, not just the first eight in a category. */
const MAX_PER_GROUP = 8

/** Total cap while filtering: lifts the per-group limit so search reaches deep matches, but still bounds
 * the (non-virtualized) list so a broad single-char query on a huge workspace can't render thousands of
 * rows. Generous enough that a real search is never truncated before the user narrows further. */
const MAX_WHEN_FILTERED = 50

/** Category heading order in the menu. */
const GROUP_ORDER = [
  'People',
  'Files',
  'Folders',
  'Tables',
  'Knowledge bases',
  'Workflows',
  'Skills',
  'Integrations',
] as const

/**
 * The `@` mention popup. Sibling of {@link SlashCommandList} with identical chrome and arrow/enter
 * navigation, but its items come reactively from the editor's {@link MentionStore} (via
 * `useSyncExternalStore`) rather than props — so the list fills in as async workspace data lands.
 */
export const MentionList = forwardRef<MentionListHandle, MentionListProps>(function MentionList(
  { query, command, store, editor },
  ref
) {
  const menu = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const rawItems = menu.items
  const containerRef = useRef<HTMLDivElement>(null)

  /**
   * Filtered, flattened in category order; `index` is the flat position for nav. A single pass over the
   * full set filters by label and buckets by group, then reads the buckets in category order — avoiding
   * a separate filter pass per group. Without a query each group is capped ({@link MAX_PER_GROUP}); with
   * a query the per-group cap is lifted (so search reaches deep matches) but the total is bounded
   * ({@link MAX_WHEN_FILTERED}) so a broad query can't flood the non-virtualized list.
   */
  const { flat, groups } = useMemo(() => {
    const q = query.trim().toLowerCase()
    const byGroup = new Map<string, MentionItem[]>()
    let shown = 0
    for (const item of rawItems) {
      if (q && !mentionItemMatches(item, q)) continue
      if (q && shown >= MAX_WHEN_FILTERED) break
      const bucket = byGroup.get(item.group)
      if (!q && bucket && bucket.length >= MAX_PER_GROUP) continue
      if (bucket) bucket.push(item)
      else byGroup.set(item.group, [item])
      shown++
    }

    const ordered: { group: string; items: { item: MentionItem; index: number }[] }[] = []
    const flat: MentionItem[] = []
    for (const group of GROUP_ORDER) {
      const inGroup = byGroup.get(group)
      if (!inGroup) continue
      ordered.push({ group, items: inGroup.map((item) => ({ item, index: flat.push(item) - 1 })) })
    }
    return { flat, groups: ordered }
  }, [rawItems, query])

  const { activeIndex, setActiveIndex, onKeyDown } = useSuggestionKeyboard(
    flat,
    command,
    containerRef
  )
  useImperativeHandle(ref, () => ({ onKeyDown }), [onKeyDown])

  return (
    <SuggestionList
      editor={editor}
      containerRef={containerRef}
      groups={groups}
      activeIndex={activeIndex}
      setActiveIndex={setActiveIndex}
      command={command}
      ariaLabel='Mentions'
      idPrefix='mention'
      emptyLabel={mentionEmptyLabel(menu)}
      itemKey={(item) => `${item.kind}:${item.id}`}
      renderItem={(item) => {
        const Icon = item.icon
        return (
          <>
            {item.kind === 'user' ? (
              <UserAvatar userId={item.id} name={item.label} image={item.image} />
            ) : (
              Icon && <Icon />
            )}
            <span>{item.label}</span>
          </>
        )
      }}
    />
  )
})
