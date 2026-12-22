'use client'

import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Checkbox } from '@sim/emcn/checkbox'
import { InlineNotice } from '@sim/emcn/status'
import type {
  ConnectorData,
  useConnectorActions,
} from '@/app/(product)/_lib/data/knowledge/connectors'

interface ConnectorRemoveDialogProps {
  connector: ConnectorData
  /** What its page or panel calls it. */
  name: string
  removal: ReturnType<typeof useConnectorActions>['removal']
}

/**
 * The question before a knowledge base's connector goes: what happens to its synced documents,
 * and, where its method allows it, whether to delete them too. It closes with the removal and
 * stays open with the reason when that is refused.
 */
export function ConnectorRemoveDialog({ connector, name, removal }: ConnectorRemoveDialogProps) {
  return (
    <AlertDialog
      target={removal.open ? connector : null}
      onClose={() => removal.onOpenChange(false)}
      title={`Remove ${name}`}
      description={
        removal.requiresDocumentDeletion
          ? 'It stops syncing and its documents are deleted from Sim'
          : 'It stops syncing. Its documents stay unless you delete them too'
      }
      confirmLabel='Remove'
      pendingLabel='Removing…'
      onConfirm={async () => {
        await removal.onConfirm()
        return false
      }}
    >
      {!removal.requiresDocumentDeletion && (
        <Checkbox
          label='Also delete synced documents'
          checked={removal.deleteDocuments}
          disabled={removal.pending}
          onCheckedChange={removal.setDeleteDocuments}
        />
      )}
      {removal.error && <InlineNotice intent='danger' message={removal.error.message} />}
    </AlertDialog>
  )
}
