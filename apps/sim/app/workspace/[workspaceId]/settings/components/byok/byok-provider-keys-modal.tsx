'use client'

import {
  Chip,
  ChipModal,
  ChipModalBody,
  ChipModalFooter,
  ChipModalHeader,
  OverflowText,
} from '@sim/emcn'
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
import type {
  BYOKManagerCapabilities,
  BYOKManagerKey,
  BYOKManagerProvider,
} from '@/app/workspace/[workspaceId]/settings/components/byok/byok-key-manager'

interface BYOKProviderKeysModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Provider whose keys are being managed; null while closed. */
  provider: BYOKManagerProvider | null
  keys: BYOKManagerKey[]
  /** Maximum keys allowed per provider; disables adding once reached. */
  maxKeys: number
  capabilities: BYOKManagerCapabilities
  onAddKey: () => void
  onUpdateKey: (key: BYOKManagerKey) => void
  onDeleteKey: (key: BYOKManagerKey) => void
}

/**
 * Lists every stored key for one provider with per-key update/delete actions.
 * Requests round-robin across the listed keys; the footer's primary action
 * adds another key until {@link BYOKProviderKeysModalProps.maxKeys} is
 * reached.
 */
export function BYOKProviderKeysModal({
  open,
  onOpenChange,
  provider,
  keys,
  maxKeys,
  capabilities,
  onAddKey,
  onUpdateKey,
  onDeleteKey,
}: BYOKProviderKeysModalProps) {
  const close = () => onOpenChange(false)
  const atCapacity = keys.length >= maxKeys

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle='Manage API keys'>
      <ChipModalHeader onClose={close}>{provider && `${provider.name} API keys`}</ChipModalHeader>
      <ChipModalBody>
        <div className='flex flex-col gap-2 px-2'>
          {keys.map((key) => (
            <div key={key.id} className='flex items-center justify-between gap-2'>
              <div className='flex min-w-0 flex-col justify-center gap-0.5'>
                <OverflowText
                  label={key.name ?? 'Unnamed key'}
                  className='text-sm text-[var(--text-body)]'
                />
                <OverflowText
                  label={
                    key.baseUrl
                      ? `${key.baseUrl} · ${key.maskedKey || 'No API key'}`
                      : key.maskedKey
                  }
                  className='font-mono text-caption text-[var(--text-muted)]'
                />
              </div>
              {(capabilities.update || capabilities.delete) && (
                <div className='flex shrink-0 items-center gap-2'>
                  {capabilities.delete && (
                    <Chip className={DESTRUCTIVE_HOVER_CLASS} onClick={() => onDeleteKey(key)}>
                      Delete
                    </Chip>
                  )}
                  {capabilities.update && <Chip onClick={() => onUpdateKey(key)}>Update</Chip>}
                </div>
              )}
            </div>
          ))}
        </div>
        {capabilities.add && atCapacity && (
          <p className='px-2 text-caption text-[var(--text-muted)]'>
            Key limit reached ({maxKeys} {maxKeys === 1 ? 'key' : 'keys'} for this provider).
          </p>
        )}
      </ChipModalBody>
      {capabilities.add && (
        <ChipModalFooter
          onCancel={close}
          primaryAction={{
            label: 'Add key',
            onClick: onAddKey,
            disabled: atCapacity,
          }}
        />
      )}
    </ChipModal>
  )
}
