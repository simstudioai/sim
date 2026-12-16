'use client'

import { useState } from 'react'
import { Dialog } from '@sim/emcn/dialog'
import { FieldFrame } from '@sim/emcn/field'
import { ToggleGroup } from '@sim/emcn/toggle-group'
import {
  type GenericSecretSource,
  type SecretSourceMode,
  useGenericSecretSourceSetup,
} from '@/app/(product)/_lib/data/search-sources'

export const GENERIC_SECRETS_SOURCE_TYPE = 'generic-secrets'
export const GENERIC_SECRETS_NAME = 'Generic Secrets'

interface GenericSecretSourceModalProps {
  organizationId: string
  source: GenericSecretSource | null
  onClose: () => void
}

export function GenericSecretSourceModal({
  organizationId,
  source,
  onClose,
}: GenericSecretSourceModalProps) {
  const [mode, setMode] = useState<SecretSourceMode>(source?.mode ?? 'organization')
  const setup = useGenericSecretSourceSetup(organizationId)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={GENERIC_SECRETS_NAME}
      confirmLabel={setup.pending ? 'Saving…' : source ? 'Save' : 'Add source'}
      confirmDisabled={setup.pending}
      onConfirm={() => setup.save(source?.id ?? null, mode)}
    >
      <FieldFrame label='Mode'>
        <ToggleGroup
          label='Mode'
          value={mode}
          onSelect={setMode}
          options={[
            { value: 'organization', label: 'Organization' },
            { value: 'member', label: 'Member' },
          ]}
        />
      </FieldFrame>
    </Dialog>
  )
}
