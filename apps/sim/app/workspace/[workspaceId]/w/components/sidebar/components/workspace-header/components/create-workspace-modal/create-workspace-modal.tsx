'use client'

import { useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'

const TITLE = 'Create workspace'

interface CreateWorkspaceModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: (name: string) => Promise<void>
  isCreating: boolean
}

/**
 * Modal for naming a new workspace before creation.
 */
export function CreateWorkspaceModal({
  open,
  onOpenChange,
  onConfirm,
  isCreating,
}: CreateWorkspaceModalProps) {
  const [name, setName] = useState('')

  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (open) setName('')
  }

  const handleSubmit = () => {
    const trimmed = name.trim()
    if (!trimmed) return
    return onConfirm(trimmed)
  }

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle={TITLE}>
      <ChipModalHeader onClose={() => onOpenChange(false)}>{TITLE}</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='input'
          title='Name'
          value={name}
          onChange={setName}
          maxLength={100}
          autoComplete='off'
          disabled={isCreating}
          required
        />
      </ChipModalBody>
      <ChipModalFooter
        onCancel={() => onOpenChange(false)}
        primaryAction={{
          label: 'Create',
          pendingLabel: 'Creating…',
          onClick: handleSubmit,
          errorFallback: "Couldn't create workspace",
          disabled: !name.trim(),
        }}
      />
    </ChipModal>
  )
}
