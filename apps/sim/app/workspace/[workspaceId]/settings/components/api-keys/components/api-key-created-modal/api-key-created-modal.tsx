'use client'

import {
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  SecretReveal,
} from '@sim/emcn'

interface ApiKeyCreatedModalProps {
  /** The new key's secret, or `null` when the modal is closed. */
  secret: string | null
  onClose: () => void
}

/** Shows a newly created key's secret, the only time it is ever shown. */
export function ApiKeyCreatedModal({ secret, onClose }: ApiKeyCreatedModalProps) {
  return (
    <ChipModal
      open={secret !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      srTitle='Your API key has been created'
    >
      <ChipModalHeader onClose={onClose}>Your API key has been created</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField type='custom' title="Copy it now. You won't see it again.">
          {secret && <SecretReveal value={secret} />}
        </ChipModalField>
      </ChipModalBody>
      <ChipModalFooter onCancel={onClose} primaryAction={{ label: 'Done', onClick: onClose }} />
    </ChipModal>
  )
}
