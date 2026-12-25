'use client'

import { ChipConfirmModal } from '@sim/emcn'

interface RevokeKeyModalProps {
  /** What the list calls one key, such as `API key`; titles the modal `Revoke <noun>`. */
  noun: string
  /** The key to revoke, or `null` when the modal is closed. */
  name: string | null
  onClose: () => void
  /** Revokes the key. Return its promise: the modal stays pending until it resolves, then closes. */
  onConfirm: () => Promise<unknown> | undefined
  /** What revoking breaks, when it is more specific than losing access. */
  consequence?: string
}

/** The one confirmation before a key is revoked. */
export function RevokeKeyModal({
  noun,
  name,
  onClose,
  onConfirm,
  consequence = 'Anything using it loses access immediately.',
}: RevokeKeyModalProps) {
  const title = `Revoke ${noun}`
  return (
    <ChipConfirmModal
      open={name !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={title}
      text={[
        { text: name ?? 'this key', bold: true },
        ' stops working. ',
        consequence,
        ' This cannot be undone',
      ]}
      confirm={{
        label: 'Revoke',
        onClick: onConfirm,
        pendingLabel: 'Revoking…',
      }}
    />
  )
}
