'use client'

import { useState } from 'react'
import {
  ORGANIZATION_API_KEY_SCOPES,
  type OrganizationApiKeyScope,
} from '@sim/db/organization-api-key-scopes'
import {
  ChipCombobox,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { ApiKeyCreatedModal } from '@/app/workspace/[workspaceId]/settings/components/api-keys/components'
import {
  DEFAULT_EXPIRY,
  expiresAtFor,
  EXPIRY_OPTIONS,
  type ExpiryOption,
} from '@/app/workspace/[workspaceId]/settings/components/api-keys/utils'
import { useCreateOrganizationApiKey } from '@/hooks/queries/organization-api-keys'

export const ORGANIZATION_API_KEY_SCOPE_LABELS: Record<OrganizationApiKeyScope, string> = {
  'org-members:read': 'Read organization members',
  'workspaces:create': 'Create workspaces',
  'workspace-members:write': 'Manage workspace members',
  'usage:read': 'Read usage',
  'usage-limits:write': 'Set credit limits',
  'access-requests:create': 'File access requests for members',
  'access-requests:review': 'Review access requests',
  'access-grants:read': 'Read access grants',
  'access-grants:write': 'Manage access grants',
  'webhooks:manage': 'Manage webhooks',
  'retired-workspaces:read': 'Read retired workspace reports',
  'retired-workspaces:write': 'Move items out of retired workspaces',
}

const SCOPE_OPTIONS = ORGANIZATION_API_KEY_SCOPES.map((scope) => ({
  value: scope,
  label: ORGANIZATION_API_KEY_SCOPE_LABELS[scope],
}))

interface CreateOrganizationApiKeyModalProps {
  organizationId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function CreateOrganizationApiKeyModal({
  organizationId,
  open,
  onOpenChange,
}: CreateOrganizationApiKeyModalProps) {
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<OrganizationApiKeyScope[]>([])
  const [expiry, setExpiry] = useState<ExpiryOption>(DEFAULT_EXPIRY)
  const [createdKey, setCreatedKey] = useState<string | null>(null)
  const createKey = useCreateOrganizationApiKey()

  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setName('')
      setScopes([])
      setExpiry(DEFAULT_EXPIRY)
    }
  }

  const canCreate = name.trim() !== '' && scopes.length > 0 && !createKey.isPending

  const handleCreate = () => {
    if (!canCreate) return
    createKey.mutate(
      {
        organizationId,
        name: name.trim(),
        scopes,
        expiresAt: expiresAtFor(expiry),
      },
      {
        onSuccess: (key) => {
          setCreatedKey(key.key)
          close()
        },
      }
    )
  }

  const close = () => {
    createKey.reset()
    onOpenChange(false)
  }

  const handleClose = () => {
    if (!createKey.isPending) close()
  }

  return (
    <>
      <ChipModal
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) handleClose()
        }}
        dismissDisabled={createKey.isPending}
        srTitle='Create organization API key'
      >
        <ChipModalHeader onClose={handleClose}>Create organization API key</ChipModalHeader>
        <ChipModalBody>
          <ChipModalField
            type='input'
            title='Name'
            value={name}
            onChange={(value) => {
              setName(value)
              if (createKey.isError) createKey.reset()
            }}
            placeholder='e.g., IT automation'
            autoComplete='off'
            required
          />
          <ChipModalField type='custom' title='Scopes' required submitOnEnter={false}>
            {(aria) => (
              <ChipCombobox
                {...aria}
                aria-label='Scopes'
                multiSelect
                options={SCOPE_OPTIONS}
                multiSelectValues={scopes}
                onMultiSelectChange={(next) => setScopes(next as OrganizationApiKeyScope[])}
                placeholder='Choose what this key can do'
              />
            )}
          </ChipModalField>
          <ChipModalField
            type='dropdown'
            title='Expires'
            value={expiry}
            onChange={(value) => setExpiry(value as ExpiryOption)}
            options={EXPIRY_OPTIONS}
            align='start'
          />
          <ChipModalError>
            {createKey.isError
              ? getErrorMessage(createKey.error, 'Failed to create API key')
              : null}
          </ChipModalError>
        </ChipModalBody>
        <ChipModalFooter
          onCancel={handleClose}
          primaryAction={{
            label: createKey.isPending ? 'Creating...' : 'Create',
            onClick: handleCreate,
            disabled: !canCreate,
          }}
        />
      </ChipModal>

      <ApiKeyCreatedModal secret={createdKey} onClose={() => setCreatedKey(null)} />
    </>
  )
}
