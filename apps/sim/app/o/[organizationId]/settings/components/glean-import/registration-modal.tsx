'use client'

import { useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  toast,
} from '@sim/emcn'
import { mcpOauthCallbackContract } from '@/lib/api/contracts/mcp'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { GLEAN_SIGN_IN_SCOPES } from '@/lib/credential-groups/managed-mcp-connectors'
import {
  useAddOrganizationAccountMcpProvider,
  useEnsureOrganizationAccounts,
} from '@/hooks/queries/organization-accounts'

interface RegistrationModalProps {
  organizationId: string
  onClose: () => void
}

/** The organization's Glean and the OAuth client its Glean admin made for Sim. */
export function RegistrationModal({ organizationId, onClose }: RegistrationModalProps) {
  const ensureAccounts = useEnsureOrganizationAccounts()
  const register = useAddOrganizationAccountMcpProvider()
  const [url, setUrl] = useState('')
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const pending = ensureAccounts.isPending || register.isPending
  const canSave = Boolean(url.trim() && clientId.trim() && clientSecret.trim()) && !pending

  const submit = () => {
    register.reset()
    // Glean joins the organization's connected accounts, which this may be the first use of.
    ensureAccounts.mutate(
      { organizationId },
      {
        onSuccess: () =>
          register.mutate(
            {
              organizationId,
              connectorId: 'glean',
              url: url.trim(),
              oauthClientId: clientId.trim(),
              oauthClientSecret: clientSecret.trim(),
            },
            {
              onSuccess: () => {
                toast.success('Glean is set up')
                onClose()
              },
            }
          ),
      }
    )
  }

  return (
    <ChipModal
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
      dismissDisabled={pending}
      srTitle='Set up Glean'
      size='md'
    >
      <ChipModalHeader onClose={onClose} closeDisabled={pending}>
        Set up Glean
      </ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='copy'
          title='Redirect URI'
          value={`${getBaseUrl()}${mcpOauthCallbackContract.path}`}
          copyLabel='Copy redirect URI'
        />
        <ChipModalField
          type='copy'
          title='Scopes'
          value={GLEAN_SIGN_IN_SCOPES.join(' ')}
          copyLabel='Copy scopes'
          hint="Your Glean admin needs this redirect URI and these scopes to create Sim's OAuth client."
        />
        <ChipModalField
          type='input'
          title='MCP URL'
          value={url}
          onChange={setUrl}
          placeholder='https://your-company-be.glean.com/mcp/default'
          disabled={pending}
          maxLength={2048}
          required
        />
        <ChipModalField
          type='input'
          title='OAuth client ID'
          value={clientId}
          onChange={setClientId}
          autoComplete='off'
          disabled={pending}
          maxLength={512}
          required
        />
        <ChipModalField
          type='input'
          inputType='password'
          title='OAuth client secret'
          value={clientSecret}
          onChange={setClientSecret}
          autoComplete='new-password'
          disabled={pending}
          maxLength={2048}
          required
        />
        <ChipModalError>{(ensureAccounts.error ?? register.error)?.message}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        cancelDisabled={pending}
        primaryAction={{
          label: pending ? 'Setting up...' : 'Set up',
          onClick: submit,
          disabled: !canSave,
        }}
      />
    </ChipModal>
  )
}
