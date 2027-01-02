'use client'

import { useId, useState } from 'react'
import {
  ORGANIZATION_API_KEY_SCOPES,
  type OrganizationApiKeyScope,
} from '@sim/db/organization-api-key-scopes'
import { ChipDropdown, ChipModalField } from '@sim/emcn'
import { ORGANIZATION_API_KEY_NAME_MAX_LENGTH } from '@/lib/api/contracts/api-keys'
import {
  CreateKeyModal,
  expiresAtFor,
} from '@/app/workspace/[workspaceId]/settings/components/keys'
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

/** Creates an organization API key through the shared `CreateKeyModal`, adding its scopes. */
export function CreateOrganizationApiKeyModal({
  organizationId,
  open,
  onOpenChange,
}: CreateOrganizationApiKeyModalProps) {
  const scopesTriggerId = useId()
  const [scopes, setScopes] = useState<OrganizationApiKeyScope[]>([])
  const createKey = useCreateOrganizationApiKey()

  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setScopes([])
  }

  return (
    <CreateKeyModal
      open={open}
      onOpenChange={onOpenChange}
      noun='API key'
      nameMaxLength={ORGANIZATION_API_KEY_NAME_MAX_LENGTH}
      canCreate={scopes.length > 0}
      onCreate={async ({ name, expiry }) => {
        const key = await createKey.mutateAsync({
          organizationId,
          name,
          scopes,
          expiresAt: expiresAtFor(expiry),
        })
        return key.key
      }}
    >
      <ChipModalField type='custom' title='Scopes' required submitOnEnter={false}>
        {(aria) => (
          <ChipDropdown
            {...aria}
            id={scopesTriggerId}
            aria-labelledby={`${aria['aria-labelledby']} ${scopesTriggerId}`}
            align='start'
            fullWidth
            multiple
            options={SCOPE_OPTIONS}
            value={scopes}
            onChange={setScopes}
            allLabel='Select scopes'
            showAllOption={false}
          />
        )}
      </ChipModalField>
    </CreateKeyModal>
  )
}
