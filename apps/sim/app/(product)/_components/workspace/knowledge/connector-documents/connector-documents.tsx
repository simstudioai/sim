'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Icon } from '@sim/emcn/icon'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { LoadMoreFooter } from '@sim/emcn/scroll-area/load-more-footer'
import { SidePanelSection } from '@sim/emcn/side-panel'
import { FailureNotice, StatusText } from '@sim/emcn/status'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import { RecordRows } from '@/app/(product)/_components/workspace/record-rows/record-rows'
import { getDocumentIndexingStatus, useUpdateDocument } from '@/app/(product)/_lib/data/knowledge'
import {
  type ConnectorDocumentFilter,
  useConnectorDocuments,
  useExcludeConnectorDocument,
  useRestoreConnectorDocument,
} from '@/app/(product)/_lib/data/knowledge/connectors'

const FILTERS: readonly ConnectorDocumentFilter[] = ['active', 'excluded', 'failed', 'skipped']
const FILTER_LABELS: Record<ConnectorDocumentFilter, string> = {
  active: 'Included',
  excluded: 'Excluded',
  failed: 'Failed',
  skipped: 'Skipped',
}
const EMPTY: Record<ConnectorDocumentFilter, string> = {
  active: 'No documents yet',
  excluded: 'No excluded documents',
  failed: 'No failed documents',
  skipped: 'No skipped documents',
}

/** Where a document that is not simply indexed stands, and why. */
function documentState(
  document: Parameters<typeof getDocumentIndexingStatus>[0] & { processingError: string | null }
) {
  const reason = document.processingError
  switch (getDocumentIndexingStatus(document)) {
    case 'failed':
      return { label: 'Failed', intent: 'danger', reason } as const
    case 'skipped':
      return { label: 'Skipped', intent: 'neutral', reason } as const
    case 'pending':
      return { label: 'Pending', intent: 'neutral', reason: null } as const
    case 'processing':
      return { label: 'Processing', intent: 'info', reason: null } as const
    default:
      return null
  }
}

interface ConnectorDocumentsProps {
  knowledgeBaseId: string
  connectorId: string
  canEdit: boolean
}

/**
 * The documents a connector synced, by status: each opens its source, a failed one can be indexed
 * again, and any can be excluded from future syncs or restored. The list pages as it scrolls.
 */
export function ConnectorDocuments({
  knowledgeBaseId,
  connectorId,
  canEdit,
}: ConnectorDocumentsProps) {
  const [filter, setFilter] = useState<ConnectorDocumentFilter>('active')
  const query = useConnectorDocuments(knowledgeBaseId, connectorId, { filter })
  const exclude = useExcludeConnectorDocument()
  const restore = useRestoreConnectorDocument()
  const retry = useUpdateDocument()
  const failure = exclude.error ?? restore.error ?? retry.error
  const busy = exclude.isPending || restore.isPending || retry.isPending
  const loading = query.isLoading || query.isPlaceholderData
  const documents = (query.data?.pages.flatMap((page) => page.documents) ?? []).filter(
    (document) =>
      filter === 'excluded'
        ? document.userExcluded
        : !document.userExcluded &&
          (filter === 'active' || getDocumentIndexingStatus(document) === filter)
  )
  const counts = loading ? undefined : query.data?.pages[0]?.counts
  const total = counts?.[filter] ?? 0

  function resetErrors() {
    exclude.reset()
    restore.reset()
    retry.reset()
  }

  function rowActions(document: (typeof documents)[number]): MenuAction[] {
    const input = { knowledgeBaseId, connectorId, documentIds: [document.id] }
    const actions: MenuAction[] = []
    if (!document.userExcluded && getDocumentIndexingStatus(document) === 'failed')
      actions.push({
        id: 'retry',
        label: 'Retry',
        icon: 'I065',
        disabled: busy,
        onSelect: () => {
          resetErrors()
          retry.mutate({
            knowledgeBaseId,
            documentId: document.id,
            updates: { retryProcessing: true },
          })
        },
      })
    actions.push(
      document.userExcluded
        ? {
            id: 'restore',
            label: 'Restore',
            icon: 'I055',
            disabled: busy,
            onSelect: () => {
              resetErrors()
              restore.mutate(input)
            },
          }
        : {
            id: 'exclude',
            label: 'Exclude',
            icon: 'I134',
            disabled: busy,
            onSelect: () => {
              resetErrors()
              exclude.mutate(input)
            },
          }
    )
    return actions
  }

  if (query.isError && !query.isFetchNextPageError)
    return (
      <FailureNotice
        message='Could not load documents'
        retrying={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    )

  return (
    <SidePanelSection>
      <PageOverflow>
        <Menu
          label='Document status'
          icon='filter'
          triggerSize='default'
          value={filter}
          onValueChange={(value) => {
            const next = FILTERS.find((item) => item === value)
            if (next) setFilter(next)
          }}
          options={FILTERS.map((value) => ({
            value,
            label: counts ? `${FILTER_LABELS[value]} (${counts[value]})` : FILTER_LABELS[value],
          }))}
        />
      </PageOverflow>
      {!loading && (
        <RecordRows label={`${FILTER_LABELS[filter]} documents`} empty={EMPTY[filter]}>
          {documents.map((document) => {
            const state = documentState(document)
            const detail = state
              ? [state.label, state.reason].filter(Boolean).join(' · ')
              : undefined
            const detailContent = state && (
              <>
                <StatusText label={state.label} intent={state.intent} />
                {state.reason && ` · ${state.reason}`}
              </>
            )
            const options = canEdit && (
              <Menu
                label={`Options for ${document.filename}`}
                icon='I108'
                actions={rowActions(document)}
              />
            )
            return document.sourceUrl ? (
              <ActivityRow
                key={document.id}
                leading={<Icon name='I075' />}
                title={document.filename}
                detail={detail}
                detailContent={detailContent}
                href={document.sourceUrl}
                options={options || undefined}
              />
            ) : (
              <ActivityRow
                key={document.id}
                leading={<Icon name='I075' />}
                title={document.filename}
                detail={detail}
                detailContent={detailContent}
                readOnly
                options={options || undefined}
              />
            )
          })}
        </RecordRows>
      )}
      {!loading && (
        <LoadMoreFooter
          state={{
            hasMore: query.hasNextPage && documents.length < total,
            loading: query.isFetchingNextPage,
            error: query.isFetchNextPageError ? 'Could not load more documents' : undefined,
            onLoadMore: () => void query.fetchNextPage(),
          }}
        />
      )}
      {failure && <FailureNotice message={failure.message} />}
    </SidePanelSection>
  )
}
