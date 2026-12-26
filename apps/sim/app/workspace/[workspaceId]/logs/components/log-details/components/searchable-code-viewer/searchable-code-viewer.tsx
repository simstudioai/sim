'use client'

import type React from 'react'
import { useRef, useState } from 'react'
import {
  Chip,
  cn,
  Code,
  CopyButton,
  DropdownMenuItem,
  DropdownMenuSeparator,
  Duplicate,
  PositionedMenu,
  Search as SearchIcon,
} from '@sim/emcn'
import { Search } from '@sim/emcn/icons'
import { createPortal } from 'react-dom'
import { FindBar } from '@/app/workspace/[workspaceId]/components/find-bar'
import { copyWithToast } from '@/app/workspace/[workspaceId]/components/row-actions'
import { useCodeViewerFeatures } from '@/hooks/use-code-viewer'

interface SearchableCodeViewerProps {
  /** The JSON text to show. */
  code: string
  /** Extra classes for the `Code.Viewer`, such as a height cap. */
  className?: string
}

/**
 * A log's JSON blob with its Copy and Search overlay, find bar and right-click menu. Renders a
 * fragment so the caller's wrapper keeps the layout.
 */
export function SearchableCodeViewer({ code, className }: SearchableCodeViewerProps) {
  const contentRef = useRef<HTMLDivElement>(null)
  const [isContextMenuOpen, setIsContextMenuOpen] = useState(false)
  const [contextMenuPosition, setContextMenuPosition] = useState({ x: 0, y: 0 })

  const {
    isSearchActive,
    searchQuery,
    setSearchQuery,
    matchCount,
    currentMatchIndex,
    activateSearch,
    closeSearch,
    goToNextMatch,
    goToPreviousMatch,
    handleMatchCountChange,
    searchInputRef,
  } = useCodeViewerFeatures({ contentRef })

  function handleContextMenu(e: React.MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    setContextMenuPosition({ x: e.clientX, y: e.clientY })
    setIsContextMenuOpen(true)
  }

  function handleCopy() {
    void copyWithToast(code, 'output')
    setIsContextMenuOpen(false)
  }

  function handleSearch() {
    activateSearch()
    setIsContextMenuOpen(false)
  }

  return (
    <>
      <div ref={contentRef} onContextMenu={handleContextMenu} className='relative'>
        <Code.Viewer
          code={code}
          language='json'
          className={cn(
            'max-w-full rounded-md border-0 bg-[var(--surface-code)]! [word-break:break-all]',
            className
          )}
          wrapText
          searchQuery={isSearchActive ? searchQuery : undefined}
          currentMatchIndex={currentMatchIndex}
          onMatchCountChange={handleMatchCountChange}
        />
        {!isSearchActive && (
          <div className='absolute top-[7px] right-[6px] z-10 flex gap-1'>
            <CopyButton value={code} variant='default' />
            <Chip
              aria-label='Search'
              type='button'
              variant='border-shadow'
              size='sm'
              iconOnly
              onClick={(e) => {
                e.stopPropagation()
                activateSearch()
              }}
              leftIcon={Search}
            />
          </div>
        )}
      </div>
      {isSearchActive && (
        <div role='presentation' className='contents' onClick={(e) => e.stopPropagation()}>
          <FindBar
            ariaLabel='Find in output'
            query={searchQuery}
            onQueryChange={setSearchQuery}
            onNext={goToNextMatch}
            onPrev={goToPreviousMatch}
            onClose={closeSearch}
            count={matchCount}
            currentIndex={currentMatchIndex}
            truncated={false}
            inputRef={searchInputRef}
          />
        </div>
      )}
      {/* Portalled so a transformed or overflow-clipped pane does not offset or cut it. */}
      {typeof document !== 'undefined' &&
        createPortal(
          <PositionedMenu
            open={isContextMenuOpen}
            position={contextMenuPosition}
            onClose={() => setIsContextMenuOpen(false)}
          >
            <DropdownMenuItem onSelect={handleCopy}>
              <Duplicate />
              Copy
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={handleSearch}>
              <SearchIcon />
              Search
            </DropdownMenuItem>
          </PositionedMenu>,
          document.body
        )}
    </>
  )
}
