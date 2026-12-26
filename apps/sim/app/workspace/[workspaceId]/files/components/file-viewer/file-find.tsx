'use client'

import { type RefObject, useCallback, useEffect } from 'react'
import { Chip } from '@sim/emcn'
import { Search } from '@sim/emcn/icons'
import type { CodeEditorHandle } from '@/components/code-editor/code-editor'
import {
  type DocumentFindText,
  FindBar,
  type FindBarProps,
  type FindController,
  useFindShortcut,
  useTextFind,
} from '@/app/workspace/[workspaceId]/components/find-bar'
import { FileControls } from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-controls'

/** A paged document's text (a PDF's text layers, a Word document's pages), page by page. */
const DOCUMENT_TEXT: DocumentFindText = {
  root: '[data-page]',
  excluded: '[aria-hidden="true"], canvas, style, script, .annotationLayer',
  block: 'p, h1, h2, h3, h4, h5, h6, pre, li, td, th, [data-page]',
  boundary: 'img, svg',
  highlight: 'document-find',
}

/**
 * Paints a document's matches. Background only: a PDF's text layer is transparent over its drawing,
 * so coloring the text would print it twice. Set on each descendant, so the tints resolve on the
 * page, which keeps the light theme's (`globals.css`).
 */
export const DOCUMENT_FIND_HIGHLIGHT_CLASS =
  '[&_::highlight(document-find)]:bg-[var(--highlight-search)] [&_::highlight(document-find-active)]:bg-[var(--highlight-search-active)]'

/** Find in a paged document whose pages, marked `data-page`, hold their text. */
export function useDocumentFind(
  enabled: boolean,
  contentRef: RefObject<HTMLElement | null>,
  viewportRef: RefObject<HTMLElement | null>
): FindController {
  return useTextFind({ text: DOCUMENT_TEXT, enabled, contentRef, viewportRef })
}

/**
 * A code or text file's find: its editor's own search, which reaches every line of a virtualized
 * document and is styled as the shared find bar. Cmd/Ctrl+F opens it from anywhere on the page,
 * not only while the editor has focus, and closes when find is turned off, as a collapsing panel
 * does. Returns what the Find button calls.
 */
export function useCodeFind(
  enabled: boolean,
  editorRef: RefObject<CodeEditorHandle | null>,
  surfaceRef: RefObject<HTMLElement | null>
): () => void {
  const open = useCallback(() => editorRef.current?.openFind(), [editorRef])
  useFindShortcut({ enabled, surfaceRef, onOpen: open })
  useEffect(() => {
    if (!enabled) editorRef.current?.closeFind()
  }, [enabled, editorRef])
  return open
}

interface FindButtonProps {
  onOpen: () => void
}

/** Opens the open file's find, as Cmd/Ctrl+F does. */
export function FindChip({ onOpen }: FindButtonProps) {
  return (
    <Chip leftIcon={Search} mobileIconOnly onClick={onOpen}>
      Find
    </Chip>
  )
}

/** {@link FindChip} in the host's bar, for a file with no toolbar of its own. Draws nothing without a host. */
export function FindButton({ onOpen }: FindButtonProps) {
  return (
    <FileControls>
      <FindChip onOpen={onOpen} />
    </FileControls>
  )
}

interface FileFindBarProps {
  find: FindController
  replace?: FindBarProps['replace']
  /**
   * Rendered as the first child of a paged preview's scroller: the bar pins to the scroller's top
   * and measures its gutter inside the scrollbar, so it floats 8px inside the first page's top
   * edge, as the find bar sits inside every other surface's corner.
   */
  inScroller?: boolean
}

/** The shared find bar over an open file, on the page gutter, while its find is open. */
export function FileFindBar({ find, replace, inScroller = false }: FileFindBarProps) {
  if (!find.isOpen) return null
  const bar = (
    <FindBar
      ariaLabel='Find in document'
      query={find.query}
      onQueryChange={find.setQuery}
      onNext={find.next}
      onPrev={find.prev}
      onClose={find.close}
      onSubmit={find.submit}
      isStale={find.isStale}
      count={find.count}
      currentIndex={find.currentIndex}
      truncated={find.truncated}
      inputRef={find.inputRef}
      replace={replace}
      onGutter
    />
  )
  return inScroller ? <div className='sticky top-2 z-[var(--z-dropdown)] h-0'>{bar}</div> : bar
}
