'use client'

import { type Ref, useId } from 'react'
import {
  CheckboxRow,
  ChipConfirmModal,
  ChipModalError,
  ChipModalField,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  MenuActionItems,
  RowActionsTrigger,
} from '@sim/emcn'
import { Eye, EyeOff } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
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
            ...state.actions.map(({ variant, ...action }) => action),
            history && {
              id: 'history',
              label: history.expanded ? 'Hide history' : 'View history',
              icon: history.expanded ? EyeOff : Eye,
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
      <ChipConfirmModal
        open={removal.open}
        onOpenChange={removal.onOpenChange}
        title={`Remove ${removal.subject}`}
        text={
          removal.requiresDocumentDeletion || removal.deleteDocuments
            ? 'Syncing stops and its synced documents are deleted from Sim'
            : removal.keptDocumentRetentionHours !== null
              ? `Syncing stops and its documents are hidden. You can restore them until ${formatDate(new Date(Date.now() + removal.keptDocumentRetentionHours * 60 * 60 * 1000))}`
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
            <CheckboxRow
              id={deleteDocumentsId}
              checked={removal.deleteDocuments}
              disabled={removal.pending}
              onCheckedChange={(checked) => removal.setDeleteDocuments(checked === true)}
            >
              <span className='text-sm text-[var(--text-primary)]'>
                Also delete synced documents
              </span>
            </CheckboxRow>
          </ChipModalField>
        )}
        <ChipModalError>
          {removal.error && getUserFacingErrorMessage(removal.error, "Couldn't remove connector")}
        </ChipModalError>
      </ChipConfirmModal>
    </>
  )
}
