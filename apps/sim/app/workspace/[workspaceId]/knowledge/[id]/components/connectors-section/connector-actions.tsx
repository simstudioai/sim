'use client'

import { type Ref, useId } from 'react'
import {
  Checkbox,
  ChipConfirmModal,
  ChipModalError,
  ChipModalField,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  MenuActionItems,
  RowActionsTrigger,
} from '@sim/emcn'
import { Clock } from '@sim/emcn/icons'
import { addHours, format } from 'date-fns'
import type { ConnectorActionState } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/use-connector-actions'

interface ConnectorActionsProps {
  /** The connection's name, which the row-actions trigger is labelled with. */
  subject: string
  state: ConnectorActionState
  triggerRef?: Ref<HTMLButtonElement>
  history?: {
    expanded: boolean
    onToggle: () => void
  }
}

export function ConnectorActions({ subject, state, triggerRef, history }: ConnectorActionsProps) {
  if (!state.canEdit && !history) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <RowActionsTrigger ref={triggerRef} aria-label={`Actions for ${subject}`} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end' width='menu'>
        <MenuActionItems
          actions={() => [
            ...state.actions.map(({ textTone, variant, active, onPrefetch, ...action }) => action),
            history && {
              id: 'history',
              label: history.expanded ? 'Hide history' : 'Sync history',
              icon: Clock,
              onSelect: history.onToggle,
            },
          ]}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface ConnectorActionFeedbackProps {
  state: ConnectorActionState
}

export function ConnectorActionFeedback({ state }: ConnectorActionFeedbackProps) {
  const deleteDocumentsId = useId()
  if (!state.canEdit) return null
  const { removal } = state
  return (
    <>
      {state.error && (
        <p role='alert' className='py-4 text-center text-sm text-[var(--text-error)]'>
          {state.error.message}
        </p>
      )}
      <ChipConfirmModal
        open={removal.open}
        onOpenChange={removal.onOpenChange}
        title='Remove connection'
        text={
          removal.requiresDocumentDeletion || removal.deleteDocuments
            ? 'Syncing stops and its synced documents are deleted from Sim'
            : removal.keptDocumentRetentionHours !== null
              ? `Syncing stops and its documents are hidden. You can restore them until ${format(addHours(new Date(), removal.keptDocumentRetentionHours), 'MMM d, yyyy')}`
              : 'Syncing stops. Synced documents remain unless you delete them below'
        }
        confirm={{
          label: 'Remove',
          pending: removal.pending,
          disabled: removal.disabled,
          pendingLabel: 'Removing…',
          onClick: removal.onConfirm,
        }}
      >
        {!removal.requiresDocumentDeletion && (
          <ChipModalField type='custom' title='Documents'>
            <div className='flex items-center gap-2'>
              <Checkbox
                id={deleteDocumentsId}
                checked={removal.deleteDocuments}
                disabled={removal.pending}
                onCheckedChange={(checked) => removal.setDeleteDocuments(checked === true)}
              />
              <label htmlFor={deleteDocumentsId}>Also delete synced documents</label>
            </div>
          </ChipModalField>
        )}
        <ChipModalError>{removal.error?.message}</ChipModalError>
      </ChipConfirmModal>
    </>
  )
}
