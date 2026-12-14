'use client'

import { useRef } from 'react'
import { Button } from '@sim/emcn/button'
import { CopyButton } from '@sim/emcn/button/copy-button'
import { FailureNotice, Spinner } from '@sim/emcn/status'
import { getErrorMessage } from '@sim/utils/errors'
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

/** The tab shows no search, so its viewer never reports a match count. */
const ignoreMatchCount = () => {}

interface CodeTabProps {
  /** Reads only while the tab is showing; a hidden tab keeps its copy current from the draft. */
  isActive: boolean
}

/**
 * The workflow's draft as read-only TypeScript: the file the CLI writes and a coding agent edits,
 * re-read as the draft settles. The header copies the CLI command that writes it into a local
 * directory, and opens the workflows-as-code guide.
 */
export function CodeTab({ isActive }: CodeTabProps) {
  const { workspaceId } = useWorkflowScope()
  const workflowId = useScopedWorkflowId()
  const { data: workflows = {} } = useWorkflowMap(workspaceId)
  const { data: code, error, isPending, isFetching, refetch } = useWorkflowCode(
    workflowId,
    isActive
  )
  const contentRef = useRef<HTMLDivElement>(null)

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
      </header>
      {/*
       * A failed refresh replaces the code rather than leaving a copy that no longer matches the
       * draft. The notice raises only while the tab shows, so a hidden tab never notifies.
       */}
      {error ? (
        isActive && (
          <FailureNotice
            title='Failed to load code'
            message={getErrorMessage(error, 'Try again.')}
            retrying={isFetching}
            onRetry={() => void refetch()}
          />
        )
      ) : isPending ? (
        <div className={styles.loading} role='status' aria-label='Loading code'>
          <Spinner />
        </div>
      ) : (
        <CodeViewer
          code={code}
          language='typescript'
          wrapText={false}
          searchQuery={undefined}
          currentMatchIndex={0}
          onMatchCountChange={ignoreMatchCount}
          contentRef={contentRef}
        />
      )}
    </div>
  )
}
