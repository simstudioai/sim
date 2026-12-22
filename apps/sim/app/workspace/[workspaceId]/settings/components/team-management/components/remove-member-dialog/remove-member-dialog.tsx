import { ChipConfirmModal } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { formatQuotedNameList } from '@sim/utils/string'

const MAX_LISTED_CREDENTIALS = 3

interface RemoveMemberDialogProps {
  open: boolean
  memberName: string
  isSelfRemoval?: boolean
  isExternalRemoval?: boolean
  /**
   * Display names of identity-bound credentials (OAuth accounts, personal env
   * keys) the member owns in organization workspaces. These stop working on
   * removal and must be reconnected by a remaining member — disclosed here,
   * never blocking.
   */
  breakingCredentials?: string[]
  /** The impact check is still loading — confirm is held until it resolves. */
  credentialImpactPending?: boolean
  /** The impact check failed — removal stays possible, with a caution shown. */
  credentialImpactFailed?: boolean
  isSubmitting?: boolean
  error?: Error | null
  onOpenChange: (open: boolean) => void
  onConfirmRemove: () => Promise<void>
  onCancel: () => void
}

export function RemoveMemberDialog({
  open,
  memberName,
  error,
  onOpenChange,
  onConfirmRemove,
  onCancel,
  isSelfRemoval = false,
  isExternalRemoval = false,
  breakingCredentials = [],
  credentialImpactPending = false,
  credentialImpactFailed = false,
  isSubmitting = false,
}: RemoveMemberDialogProps) {
  const title = isSelfRemoval
    ? 'Leave organization'
    : isExternalRemoval
      ? 'Remove external member'
      : 'Remove member'

  const errorMessage = error ? getErrorMessage(error) || 'Failed to remove member' : null

  const credentialWarning = credentialImpactFailed
    ? `Couldn't check which credentials this affects. Connected accounts tied to ${isSelfRemoval ? 'you' : 'them'} may stop working.`
    : breakingCredentials.length > 0
      ? `${breakingCredentials.length === 1 ? 'A credential' : `${breakingCredentials.length} credentials`} ${
          isSelfRemoval ? 'you own' : 'they own'
        } (${formatQuotedNameList(breakingCredentials, MAX_LISTED_CREDENTIALS)}) will stop working in organization workspaces until another member reconnects ${
          breakingCredentials.length === 1 ? 'it' : 'them'
        }.`
      : null

  return (
    <ChipConfirmModal
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel()
        onOpenChange(next)
      }}
      srTitle={title}
      title={title}
      text={
        isSelfRemoval
          ? 'Leave this organization? You lose access to its resources. This cannot be undone.'
          : isExternalRemoval
            ? [
                'Remove ',
                { text: memberName, bold: true },
                ' from all organization workspaces? They lose access to those workspaces and the credentials shared in them. This cannot be undone.',
              ]
            : [
                'Remove ',
                { text: memberName, bold: true },
                ' from the organization? This cannot be undone.',
              ]
      }
      confirm={{
        label: isSelfRemoval ? 'Leave organization' : 'Remove',
        onClick: () => onConfirmRemove(),
        pending: isSubmitting,
        /**
         * `disabled`, not `pending`: the impact check is a precondition, and
         * `pending` means "the confirm is in flight" — the primitive also
         * disables the dismiss button while pending, which must stay available
         * while we are merely loading the disclosure.
         */
        disabled: credentialImpactPending,
      }}
    >
      {credentialImpactPending ? (
        <p className='mt-1 px-2 text-caption text-[var(--text-muted)]'>
          Checking which connected credentials this affects…
        </p>
      ) : credentialWarning ? (
        <p className='mt-1 px-2 text-caption text-[var(--text-muted)]'>{credentialWarning}</p>
      ) : null}
      {errorMessage ? (
        <p role='alert' className='mt-1 px-2 text-caption text-[var(--text-error)]'>
          {errorMessage}
        </p>
      ) : null}
    </ChipConfirmModal>
  )
}
