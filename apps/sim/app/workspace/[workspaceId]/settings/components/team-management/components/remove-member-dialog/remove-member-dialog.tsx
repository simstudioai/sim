import { ChipConfirmModal } from '@sim/emcn'
import { formatQuotedNameList } from '@sim/utils/string'

const MAX_LISTED_CREDENTIALS = 3

interface RemoveMemberDialogProps {
  open: boolean
  /** The member's name, or the organization's when the viewer leaves (the title names it). */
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
  onOpenChange: (open: boolean) => void
  /** Rejects when the removal fails, so the dialog stays open with the error. */
  onConfirmRemove: () => Promise<void>
  onCancel: () => void
}

export function RemoveMemberDialog({
  open,
  memberName,
  onOpenChange,
  onConfirmRemove,
  onCancel,
  isSelfRemoval = false,
  isExternalRemoval = false,
  breakingCredentials = [],
  credentialImpactPending = false,
  credentialImpactFailed = false,
}: RemoveMemberDialogProps) {
  const title = isSelfRemoval ? `Leave ${memberName}` : `Remove ${memberName}`

  const credentialWarning = credentialImpactFailed
    ? `Couldn't check which credentials this affects. Credentials tied to ${isSelfRemoval ? 'you' : 'them'} may stop working`
    : breakingCredentials.length > 0
      ? `${breakingCredentials.length === 1 ? 'A credential' : `${breakingCredentials.length} credentials`} ${
          isSelfRemoval ? 'you own' : 'they own'
        } (${formatQuotedNameList(breakingCredentials, MAX_LISTED_CREDENTIALS)}) ${breakingCredentials.length === 1 ? 'stops' : 'stop'} working in organization workspaces until another member reconnects ${
          breakingCredentials.length === 1 ? 'it' : 'them'
        }`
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
          ? 'You lose access to its resources'
          : isExternalRemoval
            ? 'They lose access to every organization workspace and the credentials shared in them. This cannot be undone'
            : 'They lose access to the organization. This cannot be undone'
      }
      confirm={{
        label: isSelfRemoval ? 'Leave organization' : 'Remove',
        pendingLabel: isSelfRemoval ? 'Leaving…' : 'Removing…',
        onClick: onConfirmRemove,
        /**
         * `disabled`, not `pending`: the impact check is a precondition, and
         * `pending` means "the confirm is in flight" — the primitive also
         * disables the dismiss button while pending, which must stay available
         * while we are merely loading the disclosure.
         */
        disabled: credentialImpactPending,
        disabledReason: credentialImpactPending
          ? 'Checking which connected credentials this affects'
          : undefined,
      }}
    >
      {!credentialImpactPending && credentialWarning ? (
        <p className='mt-1 px-2 text-caption text-[var(--text-muted)]'>{credentialWarning}</p>
      ) : null}
    </ChipConfirmModal>
  )
}
