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
import {
  useAddOrganizationAccountMcpProvider,
  useEnsureOrganizationAccounts,
} from '@/hooks/queries/organization-accounts'

interface RegistrationModalProps {
  organizationId: string
  onClose: () => void
  onRegistered: () => void
}

/** The organization's Glean and the OAuth client its Glean admin made for Sim. */
export function RegistrationModal({
  organizationId,
  onClose,
  onRegistered,
}: RegistrationModalProps) {
  const ensureAccounts = useEnsureOrganizationAccounts()
  const register = useAddOrganizationAccountMcpProvider()
  const [url, setUrl] = useState('')
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const pending = ensureAccounts.isPending || register.isPending
  const canSave = Boolean(url.trim() && clientId.trim() && clientSecret.trim()) && !pending

  const submit = () => {
    register.reset()
    /** Glean joins the organization's connected accounts, which this may be the first use of. */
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
                toast.success('Glean registered')
                onRegistered()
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
      srTitle='Register Glean'
      size='md'
    >
      <ChipModalHeader onClose={onClose} closeDisabled={pending}>
        Register Glean
      </ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='input'
          title='MCP server address'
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
          label: pending ? 'Registering...' : 'Register',
          onClick: submit,
          disabled: !canSave,
        }}
      />
    </ChipModal>
  )
}
