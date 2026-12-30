'use client'

import { useState } from 'react'
import {
  Chip,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  toast,
} from '@sim/emcn'
import { ChevronDown, ChevronRight } from '@sim/emcn/icons'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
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

/**
 * The organization's Glean. Its URL is enough, as Sim registers itself there. Where Glean does not
 * allow that, the admin adds the OAuth client their Glean admin made instead.
 */
export function RegistrationModal({ organizationId, onClose }: RegistrationModalProps) {
  const ensureAccounts = useEnsureOrganizationAccounts()
  const register = useAddOrganizationAccountMcpProvider()
  const [url, setUrl] = useState('')
  const [usesOwnClient, setUsesOwnClient] = useState(false)
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const pending = ensureAccounts.isPending || register.isPending
  const setupError = ensureAccounts.error ?? register.error
  const hasClient = !usesOwnClient || Boolean(clientId.trim() && clientSecret.trim())
  const canSave = Boolean(url.trim()) && hasClient && !pending

  /** Hidden details are never sent, so closing the section also clears them. */
  const toggleOwnClient = () => {
    setUsesOwnClient((isOn) => !isOn)
    setClientId('')
    setClientSecret('')
  }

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
              ...(usesOwnClient && {
                oauthClientId: clientId.trim(),
                oauthClientSecret: clientSecret.trim(),
              }),
            },
            {
              onSuccess: () => {
                toast.success('Glean set up')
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
          type='input'
          title='MCP URL'
          value={url}
          onChange={setUrl}
          placeholder='https://your-company-be.glean.com/mcp/default'
          disabled={pending}
          maxLength={2048}
          required
        />
        <Chip
          leftIcon={usesOwnClient ? ChevronDown : ChevronRight}
          aria-expanded={usesOwnClient}
          disabled={pending}
          disabledReason='Setting up Glean'
          onClick={toggleOwnClient}
          className='self-start'
        >
          Use your own OAuth client
        </Chip>
        {usesOwnClient && (
          <>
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
              hint="Your Glean admin needs this redirect URI and these scopes to create Sim's OAuth client"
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
          </>
        )}
        <ChipModalError>
          {setupError && getUserFacingErrorMessage(setupError, "Couldn't set up Glean")}
        </ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        cancelDisabled={pending}
        primaryAction={{
          label: pending ? 'Setting up…' : 'Set up',
          onClick: submit,
          disabled: !canSave,
        }}
      />
    </ChipModal>
  )
}
