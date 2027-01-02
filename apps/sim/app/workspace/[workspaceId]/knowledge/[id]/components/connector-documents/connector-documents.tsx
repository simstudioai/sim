'use client'

import { ActivityRow, EmptyLine } from '@sim/emcn'
import { Ban, RefreshCw, Undo } from '@sim/emcn/icons'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsListPagination } from '@/components/settings/settings-list-pagination'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import { toastError } from '@/lib/api/client/error-toast'
import { isBlockingQueryError, readableData } from '@/lib/api/client/errors'
import type { ConnectorDocumentFilter } from '@/lib/api/contracts/knowledge/connectors'
import { getDocumentIndexingStatus } from '@/lib/knowledge/documents/types'
import { openLinkAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import {
  useConnectorDocuments,
  useExcludeConnectorDocument,
  useRestoreConnectorDocument,
} from '@/hooks/queries/kb/connectors'
import { useUpdateDocument } from '@/hooks/queries/kb/knowledge'
import { BUSY_DISABLED_REASON } from '@/components/settings/settings-header'


interface ConnectorDocumentsProps {
  knowledgeBaseId: string
  connectorId: string
  filter: ConnectorDocumentFilter
}

export function ConnectorDocuments({
  knowledgeBaseId,
  connectorId,
  filter,
}: ConnectorDocumentsProps) {
  const query = useConnectorDocuments(knowledgeBaseId, connectorId, { filter })
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query
  const blocked = isBlockingQueryError(query)
  const data = readableData(query)
  const isLoading = query.isLoading || query.isPlaceholderData
  const excludeMutation = useExcludeConnectorDocument()
  const restoreMutation = useRestoreConnectorDocument()
  const retryMutation = useUpdateDocument()
  const isRecoveryPending =
    excludeMutation.isPending || restoreMutation.isPending || retryMutation.isPending
  const documents = (data?.pages.flatMap((page) => page.documents) ?? []).filter((document) =>
    filter === 'excluded'
      ? document.userExcluded
      : !document.userExcluded &&
        (filter === 'active' || getDocumentIndexingStatus(document) === filter)
  )
  const counts = data?.pages[0]?.counts ?? { active: 0, excluded: 0, failed: 0, skipped: 0 }
  const visibleDocumentCount = counts[filter]
  const hasMoreVisibleDocuments = Boolean(hasNextPage && documents.length < visibleDocumentCount)

  return (
    <div className='flex flex-col gap-4'>
      <div className='flex flex-col gap-0.5'>
        {query.isError && (blocked || !query.isFetchNextPageError) && (
          <QueryLoadError query={query} fallback="Couldn't load documents" />
        )}
        {blocked || isLoading ? null : visibleDocumentCount === 0 ? (
          <EmptyLine>
            {filter === 'excluded'
              ? 'No excluded documents'
              : filter === 'failed'
                ? 'No failed documents'
                : filter === 'skipped'
                  ? 'No skipped documents'
                  : 'No documents yet'}
          </EmptyLine>
        ) : (
          documents.map((doc) => (
            <ActivityRow
              readOnly
              flush
              key={doc.id}
              title={doc.filename}
              detail={
                getDocumentIndexingStatus(doc) === 'failed'
                  ? 'Indexing failed'
                  : getDocumentIndexingStatus(doc) === 'skipped'
                    ? doc.processingError
                      ? `Skipped · ${doc.processingError}`
                      : 'Skipped'
                    : doc.processingStatus === 'pending'
                      ? 'Waiting to index'
                      : doc.processingStatus === 'processing'
                        ? 'Indexing'
                        : undefined
              }
              actions={
                <SettingsRowActions
                  subject={doc.filename}
                  actions={[
                    ...(getDocumentIndexingStatus(doc) === 'failed' && !doc.userExcluded
                      ? [
                          {
                            label: 'Retry indexing',
                            icon: RefreshCw,
                            primary: true,
                            disabled: isRecoveryPending,
                            disabledReason: BUSY_DISABLED_REASON,
                            onSelect: () =>
                              retryMutation.mutate(
                                {
                                  knowledgeBaseId,
                                  documentId: doc.id,
                                  updates: { retryProcessing: true },
                                },
                                {
                                  onError: (error) => toastError("Couldn't retry indexing", error),
                                }
                              ),
                          },
                        ]
                      : []),
                    ...(doc.sourceUrl ? [openLinkAction(doc.sourceUrl, 'Open source')] : []),
                    {
                      id: 'exclude',
                      label: doc.userExcluded ? 'Restore' : 'Exclude',
                      icon: doc.userExcluded ? Undo : Ban,
                      primary: doc.userExcluded,
                      disabled: isRecoveryPending,
                      disabledReason: BUSY_DISABLED_REASON,
                      onSelect: () => {
                        const mutation = doc.userExcluded ? restoreMutation : excludeMutation
                        mutation.mutate(
                          { knowledgeBaseId, connectorId, documentIds: [doc.id] },
                          {
                            onError: (error) =>
                              toastError(
                                doc.userExcluded
                                  ? "Couldn't restore document"
                                  : "Couldn't exclude document",
                                error
                              ),
                          }
                        )
                      },
                    },
                  ]}
                />
              }
            />
          ))
        )}
        <SettingsListPagination
          hasNextPage={!isLoading && hasMoreVisibleDocuments}
          isFetchingNextPage={isFetchingNextPage}
          isFetchNextPageError={query.isFetchNextPageError}
          error={query.error}
          fetchNextPage={fetchNextPage}
          fallback="Couldn't load more documents"
        />
      </div>
    </div>
  )
}
