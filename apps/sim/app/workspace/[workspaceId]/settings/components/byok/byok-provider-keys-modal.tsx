'use client'

import { ActivityRow, ChipModal, ChipModalBody, ChipModalFooter, ChipModalHeader } from '@sim/emcn'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import { countLabel } from '@/lib/core/utils/count-label'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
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
        <SettingsList title='Keys'>
          {keys.map((key) => {
            const name = key.name ?? 'Unnamed key'
            const detail = key.baseUrl
              ? `${key.baseUrl} · ${key.maskedKey || 'No API key'}`
              : key.maskedKey
            const actions = capabilities.delete ? (
              <SettingsRowActions subject={name} actions={[deleteAction(() => onDeleteKey(key))]} />
            ) : undefined
            return capabilities.update ? (
              <ActivityRow
                key={key.id}
                title={name}
                detail={detail}
                onOpen={() => onUpdateKey(key)}
                actions={actions}
              />
            ) : (
              <ActivityRow key={key.id} readOnly title={name} detail={detail} actions={actions} />
            )
          })}
        </SettingsList>
      </ChipModalBody>
      {capabilities.add && (
        <ChipModalFooter
          onCancel={close}
          primaryAction={{
            label: 'Add key',
            onClick: onAddKey,
            disabled: atCapacity,
            disabledReason: atCapacity
              ? `Max ${countLabel(maxKeys, 'key')} for this provider`
              : undefined,
          }}
        />
      )}
    </ChipModal>
  )
}
