'use client'

import { readableData } from '@/lib/api/client/errors'
import type { ConnectorDocumentFilter } from '@/lib/api/contracts/knowledge/connectors'
import { ConnectorDocumentStatusFilter } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-documents/connector-document-status-filter'
import { ConnectorDocuments } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-documents/connector-documents'
import { useConnectorDocuments } from '@/hooks/queries/kb/connectors'

interface ConnectorDocumentsTabProps {
  knowledgeBaseId: string
  connectorId: string
  filter: ConnectorDocumentFilter
}

interface ConnectorDocumentsTabFilterProps extends ConnectorDocumentsTabProps {
  onFilterChange: (filter: ConnectorDocumentFilter) => void
}

export function ConnectorDocumentsTab({
  knowledgeBaseId,
  connectorId,
  filter,
}: ConnectorDocumentsTabProps) {
  return (
    <div className='px-2'>
      <ConnectorDocuments
        knowledgeBaseId={knowledgeBaseId}
        connectorId={connectorId}
        filter={filter}
      />
    </div>
  )
}

export function ConnectorDocumentsTabFilter({
  knowledgeBaseId,
  connectorId,
  filter,
  onFilterChange,
}: ConnectorDocumentsTabFilterProps) {
  const query = useConnectorDocuments(knowledgeBaseId, connectorId, { filter })
  return (
    <ConnectorDocumentStatusFilter
      filter={filter}
      onFilterChange={onFilterChange}
      counts={readableData(query)?.pages[0]?.counts}
      isLoading={query.isLoading || query.isPlaceholderData}
    />
  )
}
