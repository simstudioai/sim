'use client'

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, cn, Code, PanelResizer } from '@sim/emcn'
import { Check, ChevronLeft, Duplicate, Search, X } from '@sim/emcn/icons'
import { AgentStreamThinkingChrome } from '@/components/agent-stream/agent-stream-chrome'
import { FindBar } from '@/app/workspace/[workspaceId]/components/find-bar'
import { copyWithToast } from '@/app/workspace/[workspaceId]/components/row-actions'
import {
  OutputContextMenu,
  StructuredOutput,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/terminal/components/output-panel/components'
import { ToggleButton } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/terminal/components/toggle-button'
import { useOutputPanelResize } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/terminal/hooks'
import { useCodeViewerFeatures } from '@/hooks/use-code-viewer'
import { useContextMenu } from '@/hooks/use-context-menu'
import type { ConsoleEntry } from '@/stores/terminal'
import { safeConsoleStringify, useTerminalStore } from '@/stores/terminal'

interface OutputCodeContentProps {
  code: string
  language: 'javascript' | 'json' | 'python' | 'bash'
  wrapText: boolean
  searchQuery: string | undefined
  currentMatchIndex: number
  onMatchCountChange: (count: number) => void
  contentRef: React.RefObject<HTMLDivElement | null>
}

function outputCodeLanguage(language: unknown): OutputCodeContentProps['language'] {
  if (language === 'shell') return 'bash'
  if (language === 'python' || language === 'json' || language === 'bash') return language
  return 'javascript'
}

const OutputCodeContent = React.memo(function OutputCodeContent({
  code,
  language,
  wrapText,
  searchQuery,
  currentMatchIndex,
  onMatchCountChange,
  contentRef,
}: OutputCodeContentProps) {
  return (
    <Code.Viewer
      code={code}
      showGutter
      language={language}
      className='m-0 min-h-full rounded-none border-0 bg-[var(--bg)] dark:bg-[var(--bg)]'
      paddingLeft={8}
      gutterStyle={{ backgroundColor: 'transparent' }}
      wrapText={wrapText}
      searchQuery={searchQuery}
      currentMatchIndex={currentMatchIndex}
      onMatchCountChange={onMatchCountChange}
      contentRef={contentRef}
      virtualized
      showCollapseColumn={language === 'json'}
    />
  )
})

/** The output panel's left-edge resize handle. */
function OutputPanelResizer() {
  const { handlePointerDown, handleStep, width, minWidth, getMaxWidth } = useOutputPanelResize()
  const maxWidth = getMaxWidth()
  return (
    <PanelResizer
      aria-label='Resize output panel'
      value={width}
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth === null ? undefined : Math.round(maxWidth)}
      onStep={handleStep}
      onPointerDown={handlePointerDown}
      className='absolute top-0 bottom-0 left-0 z-20 -ml-1 hidden w-2 md:block'
    />
  )
}

/**
 * Props for the OutputPanel component. Store-backed display settings (`wrapText`,
 * `structuredView`) are read from `useTerminalStore` directly.
 */
export interface OutputPanelProps {
  onBackToLogs: () => void
  selectedEntry: ConsoleEntry
  handleHeaderClick: () => void
  isExpanded: boolean
  expandToLastHeight: () => void
  showInput: boolean
  setShowInput: (show: boolean) => void
  hasInputData: boolean
  showCopySuccess: boolean
  handleCopy: () => void
  /** The terminal's Clear button and `⋯` menu, shared with the log list header. */
  actions: React.ReactNode
  shouldShowCodeDisplay: boolean
  outputData: unknown
}

/**
 * Output panel component that manages its own search state.
 * Accesses store-backed settings directly to reduce prop drilling.
 */
export const OutputPanel = React.memo(function OutputPanel({
  onBackToLogs,
  selectedEntry,
  handleHeaderClick,
  isExpanded,
  expandToLastHeight,
  showInput,
  setShowInput,
  hasInputData,
  showCopySuccess,
  handleCopy,
  actions,
  shouldShowCodeDisplay,
  outputData,
}: OutputPanelProps) {
  const wrapText = useTerminalStore((state) => state.wrapText)
  const setWrapText = useTerminalStore((state) => state.setWrapText)
  const structuredView = useTerminalStore((state) => state.structuredView)

  const outputContentRef = useRef<HTMLDivElement>(null)
  const {
    isSearchActive: isOutputSearchActive,
    searchQuery: outputSearchQuery,
    setSearchQuery: setOutputSearchQuery,
    matchCount,
    currentMatchIndex,
    activateSearch: activateOutputSearch,
    closeSearch: closeOutputSearch,
    goToNextMatch,
    goToPreviousMatch,
    handleMatchCountChange,
    searchInputRef: outputSearchInputRef,
  } = useCodeViewerFeatures({
    contentRef: outputContentRef,
    externalWrapText: wrapText,
    onWrapTextChange: setWrapText,
  })

  // Context menu state for output panel
  const [hasSelection, setHasSelection] = useState(false)
  const [storedSelectionText, setStoredSelectionText] = useState('')
  const {
    isOpen: isOutputMenuOpen,
    position: outputMenuPosition,
    menuRef: outputMenuRef,
    handleContextMenu: handleOutputContextMenu,
    closeMenu: closeOutputMenu,
  } = useContextMenu()

  const handleOutputPanelContextMenu = useCallback(
    (e: React.MouseEvent) => {
      const selection = window.getSelection()
      const selectionText = selection?.toString() || ''
      setStoredSelectionText(selectionText)
      setHasSelection(selectionText.length > 0)
      handleOutputContextMenu(e)
    },
    [handleOutputContextMenu]
  )

  const handleCopySelection = useCallback(() => {
    if (storedSelectionText) void copyWithToast(storedSelectionText, 'selection')
  }, [storedSelectionText])

  const handleCopyClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      handleCopy()
    },
    [handleCopy]
  )

  const handleSearchClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      activateOutputSearch()
    },
    [activateOutputSearch]
  )

  const handleCloseSearchClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      closeOutputSearch()
    },
    [closeOutputSearch]
  )

  const handleOutputButtonClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      if (!isExpanded) {
        expandToLastHeight()
      }
      if (showInput) setShowInput(false)
    },
    [isExpanded, expandToLastHeight, showInput, setShowInput]
  )

  const handleInputButtonClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      if (!isExpanded) {
        expandToLastHeight()
      }
      setShowInput(true)
    },
    [isExpanded, expandToLastHeight, setShowInput]
  )

  const handleToggleButtonClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      handleHeaderClick()
    },
    [handleHeaderClick]
  )

  /**
   * Track text selection state for context menu.
   * Skip updates when the context menu is open to prevent the selection
   * state from changing mid-click (which would disable the copy button).
   */
  useEffect(() => {
    const handleSelectionChange = () => {
      if (isOutputMenuOpen) return

      const selection = window.getSelection()
      setHasSelection(Boolean(selection && selection.toString().length > 0))
    }

    document.addEventListener('selectionchange', handleSelectionChange)
    return () => document.removeEventListener('selectionchange', handleSelectionChange)
  }, [isOutputMenuOpen])

  // Memoize the search query for structured output to avoid re-renders
  const structuredSearchQuery = useMemo(
    () => (isOutputSearchActive ? outputSearchQuery : undefined),
    [isOutputSearchActive, outputSearchQuery]
  )

  const outputDataStringified = useMemo(() => {
    if (
      structuredView ||
      shouldShowCodeDisplay ||
      outputData === null ||
      outputData === undefined
    ) {
      return ''
    }

    return safeConsoleStringify(outputData)
  }, [outputData, shouldShowCodeDisplay, structuredView])

  return (
    <>
      <div
        className='absolute top-0 right-0 bottom-0 flex flex-col border-l border-[var(--border)] bg-[var(--bg)] max-md:w-full!'
        style={{ width: 'var(--output-panel-width)' }}
      >
        <OutputPanelResizer />

        {/* Header */}
        <div
          className='group flex h-11 shrink-0 cursor-pointer items-center justify-between bg-[var(--bg)] pr-4 pl-2.5 md:h-7.5'
          onClick={handleHeaderClick}
        >
          <div className='flex items-center'>
            <Button
              variant='ghost'
              size='icon-sm'
              aria-label='Back'
              className='size-11 md:hidden'
              onClick={(event) => {
                event.stopPropagation()
                onBackToLogs()
              }}
            >
              <ChevronLeft className='size-3.5' />
            </Button>
            <Button
              variant='ghost'
              className={cn(
                'text-control',
                !showInput ? 'text-[var(--text-primary)]!' : 'text-[var(--text-icon)]!'
              )}
              onClick={handleOutputButtonClick}
              aria-label='Show output'
            >
              Output
            </Button>
            {hasInputData && (
              <Button
                variant='ghost'
                className={cn(
                  'text-control',
                  showInput ? 'text-[var(--text-primary)]!' : 'text-[var(--text-icon)]!'
                )}
                onClick={handleInputButtonClick}
                aria-label='Show input'
              >
                Input
              </Button>
            )}
          </div>
          <div className='flex shrink-0 items-center gap-2'>
            {isOutputSearchActive ? (
              <Button
                variant='ghost'
                onClick={handleCloseSearchClick}
                aria-label='Close search'
                iconPadding='md'
                className='-m-1.5'
              >
                <X className='size-3.5' />
              </Button>
            ) : (
              <Button
                variant='ghost'
                onClick={handleSearchClick}
                aria-label='Search in output'
                iconPadding='md'
                className='-m-1.5'
              >
                <Search className='size-3.5' />
              </Button>
            )}

            <Button
              variant='ghost'
              onClick={handleCopyClick}
              aria-label={showCopySuccess ? 'Copied' : 'Copy output'}
              iconPadding='md'
              className='-m-1.5'
            >
              {showCopySuccess ? (
                <Check className='size-3.5' />
              ) : (
                <Duplicate className='size-3.5' />
              )}
            </Button>
            {actions}
            <ToggleButton isExpanded={isExpanded} onClick={handleToggleButtonClick} />
          </div>
        </div>

        {isOutputSearchActive && (
          <div
            role='presentation'
            className='absolute inset-x-0 top-9 md:top-[22px]'
            onClick={(e) => e.stopPropagation()}
            data-toolbar-root
            data-search-active='true'
          >
            <FindBar
              ariaLabel='Search in output'
              query={outputSearchQuery}
              onQueryChange={setOutputSearchQuery}
              onNext={goToNextMatch}
              onPrev={goToPreviousMatch}
              onClose={closeOutputSearch}
              count={matchCount}
              currentIndex={currentMatchIndex}
              truncated={false}
              isLoading={false}
              inputRef={outputSearchInputRef}
            />
          </div>
        )}

        {/* Content */}
        <div
          className={cn('flex-1 overflow-y-auto', !wrapText && 'overflow-x-auto')}
          onContextMenu={handleOutputPanelContextMenu}
        >
          {!showInput && selectedEntry.agentStreamThinking && (
            <div className='border-b border-[var(--border)] px-3 pt-3'>
              <AgentStreamThinkingChrome
                thinking={selectedEntry.agentStreamThinking}
                isStreaming={Boolean(selectedEntry.isRunning && selectedEntry.agentStreamActive)}
              />
            </div>
          )}
          {shouldShowCodeDisplay ? (
            <OutputCodeContent
              code={selectedEntry.input.code}
              language={outputCodeLanguage(selectedEntry.input.language)}
              wrapText={wrapText}
              searchQuery={structuredSearchQuery}
              currentMatchIndex={currentMatchIndex}
              onMatchCountChange={handleMatchCountChange}
              contentRef={outputContentRef}
            />
          ) : structuredView ? (
            <StructuredOutput
              data={outputData}
              wrapText={wrapText}
              isError={!showInput && Boolean(selectedEntry.error)}
              isRunning={!showInput && Boolean(selectedEntry.isRunning)}
              className='min-h-full'
              searchQuery={structuredSearchQuery}
              currentMatchIndex={currentMatchIndex}
              onMatchCountChange={handleMatchCountChange}
              contentRef={outputContentRef}
            />
          ) : (
            <OutputCodeContent
              code={outputDataStringified}
              language='json'
              wrapText={wrapText}
              searchQuery={structuredSearchQuery}
              currentMatchIndex={currentMatchIndex}
              onMatchCountChange={handleMatchCountChange}
              contentRef={outputContentRef}
            />
          )}
        </div>
      </div>

      {/* Output Panel Context Menu */}
      <OutputContextMenu
        isOpen={isOutputMenuOpen}
        position={outputMenuPosition}
        menuRef={outputMenuRef}
        onClose={closeOutputMenu}
        onCopySelection={handleCopySelection}
        onCopyAll={handleCopy}
        onSearch={activateOutputSearch}
        hasSelection={hasSelection}
      />
    </>
  )
})
