'use client'

import { type RefObject, useCallback, useEffect } from 'react'
import { Chip, Tooltip } from '@sim/emcn'
import { Search } from '@sim/emcn/icons'
import type { CodeEditorHandle } from '@/components/code-editor/code-editor'
import { formatShortcut } from '@/lib/core/utils/platform'
import {
  FindBar,
  type FindBarProps,
  type FindController,
  useFindShortcut,
} from '@/app/workspace/[workspaceId]/components/find-bar'
import {
  FileControls,
  useFileControlsEdge,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-controls'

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

interface FindChipProps extends FindButtonProps {
  /** Another control comes before Find in the host's bar, so that control takes the edge. */
  follows?: boolean
}

/** Opens the open file's find, as Cmd/Ctrl+F does. It leads the host's bar when the slot does. */
export function FindChip({ onOpen, follows = false }: FindChipProps) {
  const hostEdge = useFileControlsEdge()
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <Chip
          leftIcon={Search}
          mobileIconOnly
          edge={follows ? undefined : hostEdge}
          onClick={onOpen}
        >
          Find
        </Chip>
      </Tooltip.Trigger>
      <Tooltip.Content>
        <Tooltip.Shortcut keys={formatShortcut('F')}>Find</Tooltip.Shortcut>
      </Tooltip.Content>
    </Tooltip.Root>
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
