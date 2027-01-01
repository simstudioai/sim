import { type ReactNode, type RefObject, useEffect, useId } from 'react'
import { cn, forcedColorsCursorClass, MENU_STYLES, MenuLoadingRow } from '@sim/emcn'
import type { Editor } from '@tiptap/core'
import {
  SUGGESTION_GROUP_LABEL_CLASS,
  SUGGESTION_ITEM_CLASS,
  SUGGESTION_SCROLL_CLASS,
  SUGGESTION_SURFACE_CLASS,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/menus/suggestion-menu-chrome'

/** A labeled run of items; `index` is each item's flat position, used for keyboard nav + scroll. */
interface SuggestionGroup<T> {
  group: string
  items: { item: T; index: number }[]
}

interface SuggestionListProps<T> {
  /** The editor whose contenteditable keeps focus while the menu is open — wired as the ARIA combobox. */
  editor: Editor
  /** Scroll container ref, shared with the list's `useSuggestionKeyboard` for scroll-into-view. */
  containerRef: RefObject<HTMLDivElement | null>
  groups: SuggestionGroup<T>[]
  activeIndex: number
  setActiveIndex: (index: number) => void
  /** Inserts the chosen item (the suggestion plugin's `command`). */
  command: (item: T) => void
  ariaLabel: string
  /** Human-readable prefix; an instance identifier keeps IDs unique across editors. */
  idPrefix: string
  /** Shown in place of the list when there are no groups and nothing is loading. */
  emptyLabel: string
  /** With no groups yet, the rows are still arriving: one unworded spinner row. */
  loading?: boolean
  itemKey: (item: T) => string
  renderItem: (item: T) => ReactNode
}

/**
 * The shared grouped-list shell for the `/` and `@` suggestion menus: the bordered surface, the empty
 * state, the `role="listbox"` → `role="group"` → option-button structure, and the active-row / hover /
 * click-selection wiring. Each menu computes its own `groups` and supplies `itemKey`/`renderItem`;
 * everything else (chrome, a11y, navigation hooks) lives here so the two menus stay identical.
 *
 * Accessibility: focus stays in the editor's contenteditable while the user arrows the menu, so the
 * editor is wired as the combobox — it gets `aria-haspopup`/`aria-expanded`/`aria-controls` and an
 * `aria-activedescendant` pointing at the active option's id, the standard pattern for announcing the
 * active row without moving focus. The attributes are removed when the menu closes (unmount).
 */
export function SuggestionList<T>({
  editor,
  containerRef,
  groups,
  activeIndex,
  setActiveIndex,
  command,
  ariaLabel,
  idPrefix,
  emptyLabel,
  loading = false,
  itemKey,
  renderItem,
}: SuggestionListProps<T>) {
  const instanceId = useId()
  const optionIdPrefix = `${idPrefix}-${instanceId}`
  const listboxId = `${optionIdPrefix}-listbox`
  const hasOptions = groups.length > 0
  const activeOptionId = hasOptions ? `${optionIdPrefix}-${activeIndex}` : null

  useEffect(() => {
    if (editor.isDestroyed) return
    const dom = editor.view.dom
    dom.setAttribute('aria-haspopup', 'listbox')
    dom.setAttribute('aria-expanded', 'true')
    return () => {
      dom.removeAttribute('aria-haspopup')
      dom.removeAttribute('aria-expanded')
      dom.removeAttribute('aria-controls')
      dom.removeAttribute('aria-activedescendant')
    }
  }, [editor])

  useEffect(() => {
    if (editor.isDestroyed) return
    const dom = editor.view.dom
    if (activeOptionId) {
      dom.setAttribute('aria-controls', listboxId)
      dom.setAttribute('aria-activedescendant', activeOptionId)
    } else {
      dom.removeAttribute('aria-controls')
      dom.removeAttribute('aria-activedescendant')
    }
  }, [editor, listboxId, activeOptionId])

  if (!hasOptions) {
    return (
      <div className={SUGGESTION_SURFACE_CLASS}>
        {loading ? (
          <MenuLoadingRow />
        ) : (
          <p role='status' className={MENU_STYLES.heading}>
            {emptyLabel}
          </p>
        )}
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      id={listboxId}
      role='listbox'
      aria-label={ariaLabel}
      className={cn(SUGGESTION_SURFACE_CLASS, SUGGESTION_SCROLL_CLASS)}
    >
      {groups.map((group) => (
        <div key={group.group} role='group' aria-label={group.group}>
          <p aria-hidden='true' className={SUGGESTION_GROUP_LABEL_CLASS}>
            {group.group}
          </p>
          {group.items.map(({ item, index }) => (
            <button
              key={itemKey(item)}
              type='button'
              role='option'
              id={`${optionIdPrefix}-${index}`}
              tabIndex={-1}
              aria-selected={index === activeIndex}
              data-index={index}
              className={cn(
                SUGGESTION_ITEM_CLASS,
                index === activeIndex && `bg-[var(--surface-hover)] ${forcedColorsCursorClass}`
              )}
              onMouseEnter={() => setActiveIndex(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => command(item)}
            >
              {renderItem(item)}
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}
