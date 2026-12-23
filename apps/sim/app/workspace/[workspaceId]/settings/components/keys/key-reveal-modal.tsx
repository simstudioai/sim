'use client'

import {
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  SecretReveal,
} from '@sim/emcn'

interface KeyRevealModalProps {
  /** What was created, such as `API key`; titles the modal `<noun> created`. */
  noun: string
  /** The new key's secret, or `null` when the modal is closed. */
  secret: string | null
  onClose: () => void
}

/** Shows a newly created key's secret, the only time it is ever shown: copy it, then Done. */
export function KeyRevealModal({ noun, secret, onClose }: KeyRevealModalProps) {
  const title = `${noun} created`
  return (
    <ChipModal
      open={secret !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      srTitle={title}
    >
      <ChipModalHeader onClose={onClose}>{title}</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField type='custom' title="Copy it now. You won't see it again.">
          {secret && <SecretReveal value={secret} />}
        </ChipModalField>
      </ChipModalBody>
      <ChipModalFooter hideCancel primaryAction={{ label: 'Done', onClick: onClose }} />
    </ChipModal>
  )
}
