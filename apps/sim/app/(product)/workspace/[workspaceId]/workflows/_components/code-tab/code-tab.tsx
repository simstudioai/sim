'use client'

import { useRef } from 'react'
import { Button } from '@sim/emcn/button'
import { CopyButton } from '@sim/emcn/button/copy-button'
import { FailureNotice } from '@sim/emcn/status'
import { getErrorMessage } from '@sim/utils/errors'
import { FindBar } from '@/components/find-bar/find-bar'
import { useCodeViewerFeatures } from '@/app/(product)/_lib/data/code-viewer'
import {
  useScopedWorkflowId,
  useWorkflowMap,
  useWorkflowScope,
} from '@/app/(product)/_lib/data/workflows'
import {
  useWorkflowCode,
  WORKFLOW_CODE_DOCS_URL,
  workflowCodeCliCommand,
} from '@/app/(product)/_lib/data/workflows/code'
import styles from '@/app/(product)/workspace/[workspaceId]/workflows/_components/code-tab/code-tab.module.css'
import { CodeViewer } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/code-viewer/code-viewer'

interface CodeTabProps {
  /** Reads only while the tab is showing; a hidden tab keeps its copy current from the draft. */
  isActive: boolean
}

/**
 * The workflow's draft as read-only TypeScript: the file the CLI writes and a coding agent edits,
 * re-read as the draft settles. The header copies the CLI command that writes it into a local
 * directory, opens the workflows-as-code guide, and searches the code.
 */
export function CodeTab({ isActive }: CodeTabProps) {
  const { workspaceId } = useWorkflowScope()
  const workflowId = useScopedWorkflowId()
  const { data: workflows = {} } = useWorkflowMap(workspaceId)
  const {
    data: code,
    error,
    isPending,
    isFetching,
    refetch,
  } = useWorkflowCode(workflowId, isActive)
  const contentRef = useRef<HTMLDivElement>(null)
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
  const hasCode = !error && !isPending

  return (
    <div className={styles.panel}>
      <header className={styles.header}>
        <h2 className={styles.title} data-type='T059'>
          workflow.ts
        </h2>
        <CopyButton
          label='Copy CLI command'
          text={workflowCodeCliCommand(workflowId, workflows[workflowId]?.name ?? '')}
        />
        <Button label='Docs' iconLeft='I082' size='sm' href={WORKFLOW_CODE_DOCS_URL} />
        {hasCode && (
          <Button
            label={isSearchActive ? 'Close search' : 'Search code'}
            iconLeft={isSearchActive ? 'I105' : 'I089'}
            size='sm'
            onClick={isSearchActive ? closeSearch : activateSearch}
          />
        )}
      </header>
      {hasCode && isSearchActive && (
        <div className={styles.search}>
          <FindBar
            label='Search code'
            query={searchQuery}
            onQueryChange={setSearchQuery}
            inputRef={searchInputRef}
            results={{ index: currentMatchIndex, count: matchCount }}
            onStep={(direction) => (direction === 1 ? goToNextMatch() : goToPreviousMatch())}
            onClose={closeSearch}
          />
        </div>
      )}
      {/*
       * A failed refresh replaces the code rather than leaving a copy that no longer matches the
       * draft. The notice raises only while the tab shows, so a hidden tab never notifies.
       */}
      {error
        ? isActive && (
            <FailureNotice
              title='Failed to load code'
              message={getErrorMessage(error, 'Try again.')}
              retrying={isFetching}
              onRetry={() => void refetch()}
            />
          )
        : !isPending && (
            <CodeViewer
              code={code}
              language='typescript'
              wrapText={false}
              searchQuery={isSearchActive ? searchQuery : undefined}
              currentMatchIndex={currentMatchIndex}
              onMatchCountChange={handleMatchCountChange}
              contentRef={contentRef}
            />
          )}
    </div>
  )
}
