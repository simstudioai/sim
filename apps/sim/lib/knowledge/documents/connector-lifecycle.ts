import { document, knowledgeConnector } from '@sim/db/schema'
import { sql } from 'drizzle-orm'

/**
 * Whether the connector a document names still shows its documents: not deleted, archived, or
 * held restorable after a disconnect. Correlated on `knowledge_connector`, so it belongs inside a
 * clause that has already matched the connector to the document.
 */
export function connectorShowsDocuments() {
  return sql`(${knowledgeConnector.deletedAt} IS NULL
    AND ${knowledgeConnector.archivedAt} IS NULL
    AND ${knowledgeConnector.restorableUntil} IS NULL)`
}

/** A removed source hides its documents immediately, before permanent cleanup catches up. */
export function documentConnectorIsActive() {
  return sql`(${document.connectorId} IS NULL OR EXISTS (
    SELECT 1 FROM ${knowledgeConnector}
    WHERE ${knowledgeConnector.id} = ${document.connectorId}
      AND ${knowledgeConnector.knowledgeBaseId} = ${document.knowledgeBaseId}
      AND ${connectorShowsDocuments()}
  ))`
}
