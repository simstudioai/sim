'use client'

import { readableData } from '@/lib/api/client/errors'
import type { ConnectorDocumentFilter } from '@/lib/api/contracts/knowledge/connectors'
import { ConnectorDocumentStatusFilter } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-documents/connector-document-status-filter'
import { useConnectorDocuments } from '@/hooks/queries/kb/connectors'

interface ConnectorDocumentsTabFilterProps {
  knowledgeBaseId: string
  connectorId: string
  filter: ConnectorDocumentFilter
  onFilterChange: (filter: ConnectorDocumentFilter) => void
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
