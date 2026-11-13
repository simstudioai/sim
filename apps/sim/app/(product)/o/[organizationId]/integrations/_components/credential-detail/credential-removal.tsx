'use client'

import { useState } from 'react'
import { ConfirmDialog } from '@sim/emcn/modal/confirm-dialog'
import type { IntegrationCredential } from '@/app/(product)/_lib/integrations/credential-model'

interface CredentialRemovalProps {
  target: IntegrationCredential | null
  onClose: () => void
  onConfirm: (credential: IntegrationCredential) => Promise<unknown>
}

/**
 * Asks before a credential goes: a secret is deleted with its value, anything else disconnected.
 * The verb holds through the close animation, after the caller has cleared its target.
 */
export function CredentialRemoval({ target, onClose, onConfirm }: CredentialRemovalProps) {
  const [secret, setSecret] = useState(false)
  if (target && (target.type === 'secret') !== secret) setSecret(target.type === 'secret')
  return (
    <ConfirmDialog
      target={target}
      onClose={onClose}
      title={(credential) => `${secret ? 'Delete' : 'Disconnect'} ${credential.displayName}`}
      description={
        secret
          ? 'Workflows using this secret will stop working.'
          : 'People and workflows using this credential will lose access.'
      }
      confirmLabel={secret ? 'Delete' : 'Disconnect'}
      pendingLabel={secret ? 'Deleting…' : 'Disconnecting…'}
      onConfirm={onConfirm}
    />
  )
}
