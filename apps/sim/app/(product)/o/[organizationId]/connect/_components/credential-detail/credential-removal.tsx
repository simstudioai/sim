'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { ListField } from '@sim/emcn/field/list-field'
import { InlineNotice } from '@sim/emcn/status'
import { useDisconnectWorkflowUsage } from '@/app/(product)/_lib/data/credential-workflow-usage'
import type { IntegrationCredential } from '@/app/(product)/_lib/integrations/credential-model'

interface CredentialRemovalProps {
  target: IntegrationCredential | null
  onClose: () => void
  onConfirm: (credential: IntegrationCredential) => Promise<unknown>
}

/**
 * Asks before a credential goes: a secret is deleted with its value, anything else disconnected.
 * A workspace credential first names the deployed workflows that would stop working; Disconnect
 * waits for that check. The verb holds through the close animation, after the caller has cleared
 * its target.
 */
export function CredentialRemoval({ target, onClose, onConfirm }: CredentialRemovalProps) {
  const [secret, setSecret] = useState(false)
  if (target && (target.type === 'secret') !== secret) setSecret(target.type === 'secret')
  const usage = useDisconnectWorkflowUsage(target)
  return (
    <AlertDialog
      target={target}
      onClose={onClose}
      title={(credential) => `${secret ? 'Delete' : 'Disconnect'} ${credential.displayName}`}
      description={
        secret
          ? 'Workflows using this secret will stop working.'
          : (usage.warning ?? 'People and workflows using this credential will lose access.')
      }
      confirmLabel={secret ? 'Delete' : 'Disconnect'}
      pendingLabel={secret ? 'Deleting…' : 'Disconnecting…'}
      confirmDisabled={usage.checking}
      onConfirm={onConfirm}
    >
      {usage.checking && <InlineNotice message='Checking deployed workflows…' />}
      {usage.failure && <InlineNotice message={usage.failure} />}
      <ListField
        label='Deployed workflows'
        groups={[{ id: 'workflows', items: usage.workflows }]}
      />
    </AlertDialog>
  )
}
