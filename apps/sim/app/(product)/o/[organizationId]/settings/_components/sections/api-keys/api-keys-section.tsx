'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { Checkbox } from '@sim/emcn/checkbox'
import { Dialog } from '@sim/emcn/dialog'
import { FieldFrame, SelectField, TextField } from '@sim/emcn/field'
import { AutofillDecoys } from '@sim/emcn/field/autofill-decoys'
import { SecretField } from '@sim/emcn/field/value-fields'
import { Menu } from '@sim/emcn/menu'
import { StatusTag } from '@sim/emcn/status'
import { getErrorMessage } from '@sim/utils/errors'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsRead } from '@/app/(product)/_components/settings-parts/settings-read'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import {
  ORGANIZATION_API_KEY_SCOPE_OPTIONS,
  type OrganizationApiKey,
  type OrganizationApiKeyScopeValue,
  organizationApiKeyScopeLabel,
  useCreateOrganizationApiKey,
  useDeleteOrganizationApiKey,
  useOrganizationApiKeys,
} from '@/app/(product)/_lib/data/organization-api-keys'
import {
  API_KEY_EXPIRY_OPTIONS,
  type ApiKeyExpiry,
  apiKeyCaption,
  apiKeyExpiresAt,
} from '@/app/(product)/_lib/shared/api-keys'
import type { SettingsSectionProps } from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'
import styles from '@/app/(product)/o/[organizationId]/settings/_components/sections/api-keys/api-keys-section.module.css'

interface CreateKeyModalProps {
  organizationId: string
  onClose: () => void
}

/** Names a new organization key and picks its scopes, then shows the key once to copy. */
function CreateKeyModal({ organizationId, onClose }: CreateKeyModalProps) {
  const create = useCreateOrganizationApiKey()
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<OrganizationApiKeyScopeValue[]>([])
  const [expiry, setExpiry] = useState<ApiKeyExpiry>('never')
  const [created, setCreated] = useState<string | null>(null)
  const toggleScope = (scope: OrganizationApiKeyScopeValue, checked: boolean) =>
    setScopes((current) =>
      checked ? [...current, scope] : current.filter((existing) => existing !== scope)
    )
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      title={created ? 'Your API key has been created' : 'Create API key'}
      description={created ? undefined : 'Give your organization’s automation a key of its own'}
      confirmLabel={created ? undefined : 'Create API key'}
      cancelLabel={created ? 'Done' : undefined}
      confirmDisabled={!created && (!name.trim() || scopes.length === 0)}
      onConfirm={
        created
          ? undefined
          : async () => {
              try {
                const key = await create.mutateAsync({
                  organizationId,
                  name: name.trim(),
                  scopes,
                  expiresAt: apiKeyExpiresAt(expiry),
                })
                setCreated(key.key)
              } catch (error) {
                throw new Error(getErrorMessage(error, 'Failed to create the key'))
              }
              return false
            }
      }
    >
      {created ? (
        <SecretField
          label='API key'
          placeholder='API key'
          value={created}
          hint="Copy it now. It won't be shown again."
          readOnly
          copyable
        />
      ) : (
        <>
          <TextField
            label='Name'
            placeholder='e.g., IT automation'
            value={name}
            onChange={setName}
            maxLength={100}
            autoComplete='off'
            required
          />
          <FieldFrame label='Scopes'>
            <div className={styles.scopes}>
              {ORGANIZATION_API_KEY_SCOPE_OPTIONS.map((option) => (
                <Checkbox
                  key={option.value}
                  label={option.label}
                  checked={scopes.includes(option.value)}
                  onCheckedChange={(checked) => toggleScope(option.value, checked)}
                />
              ))}
            </div>
          </FieldFrame>
          <SelectField
            label='Expires'
            options={API_KEY_EXPIRY_OPTIONS}
            value={expiry}
            onValueChange={setExpiry}
          />
          <AutofillDecoys />
        </>
      )}
    </Dialog>
  )
}

/**
 * Organization API keys: keys the organization owns, for automation that manages it. A key acts as
 * the organization within its scopes, so it outlives the admin who created it.
 */
export default function ApiKeysSection({ organization }: SettingsSectionProps) {
  const organizationId = organization.organization.id
  const keys = useOrganizationApiKeys(organizationId)
  const remove = useDeleteOrganizationApiKey()
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<OrganizationApiKey | null>(null)
  return (
    <SectionStack>
      <SettingsPageHeader />
      <SettingsRead query={keys} failureMessage='Failed to load API keys'>
        {(data) => (
          <>
            <SettingsList
              title='Keys'
              empty={data.length ? undefined : { title: 'No API keys yet' }}
            >
              {data.map((key) => (
                <SettingsRow key={key.id} label={key.name} description={apiKeyCaption(key)}>
                  <>
                    {key.scopes.map((scope) => (
                      <StatusTag key={scope} label={organizationApiKeyScopeLabel(scope)} />
                    ))}
                    <Menu
                      label={`Actions for ${key.name}`}
                      icon='I108'
                      align='end'
                      actions={[
                        {
                          id: 'delete',
                          label: 'Delete',
                          destructive: true,
                          onSelect: () => setDeleting(key),
                        },
                      ]}
                    />
                  </>
                </SettingsRow>
              ))}
            </SettingsList>
            <SettingsSection title='Manage'>
              <SettingsRow
                label='New key'
                description='Create a key for your organization’s automation'
              >
                <Button size='sm' iconLeft='I074' onClick={() => setCreating(true)}>
                  Create API key
                </Button>
              </SettingsRow>
            </SettingsSection>
          </>
        )}
      </SettingsRead>
      {creating && (
        <CreateKeyModal organizationId={organizationId} onClose={() => setCreating(false)} />
      )}
      <AlertDialog
        target={deleting}
        onClose={() => setDeleting(null)}
        title={(key) => `Delete ${key.name}`}
        description='Automation using it loses access at once'
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={async (key) => {
          await remove.mutateAsync({ organizationId, keyId: key.id })
        }}
      />
    </SectionStack>
  )
}
