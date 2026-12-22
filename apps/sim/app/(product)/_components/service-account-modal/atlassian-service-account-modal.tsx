'use client'

import { SelectField, TextField } from '@sim/emcn/field'
import { SecretField } from '@sim/emcn/field/value-fields'
import { ServiceAccountDialog } from '@/app/(product)/_components/service-account-modal/service-account-dialog'
import {
  type ResourceScope,
  useAtlassianServiceAccount,
} from '@/app/(product)/_lib/data/credentials'

interface AtlassianServiceAccountModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  scope: ResourceScope
  serviceAccountProviderId: string
  /** The vendor the setup is titled with (family name, e.g. "Atlassian"). */
  serviceName: string
  /** Receives the new credential id so the picker can select it. */
  onCreated: (credentialId: string) => void
  /** The product the setup was opened from, recorded on the credential and naming its token hint. */
  atlassianProduct?: 'jira' | 'confluence'
  /** A product-specific setup guide, in place of the Atlassian service-account guide. */
  setupGuideUrl?: string
}

/**
 * Adds an Atlassian service account from a site domain and a scoped API token or, chosen in the
 * Authentication select, an OAuth 2.0 credential's client ID and secret. The domain field warns
 * when it does not look like an Atlassian site, and the server's verification failure reads as
 * what to fix: the token or client credentials, the domain or Atlassian's availability.
 */
export function AtlassianServiceAccountModal({
  open,
  onOpenChange,
  scope,
  serviceAccountProviderId,
  serviceName,
  onCreated,
  atlassianProduct,
  setupGuideUrl,
}: AtlassianServiceAccountModalProps) {
  const form = useAtlassianServiceAccount({
    open,
    scope,
    atlassianProduct,
    setupGuideUrl,
    onCreated,
  })

  return (
    <ServiceAccountDialog
      open={open}
      onOpenChange={onOpenChange}
      serviceAccountProviderId={serviceAccountProviderId}
      title={`Add ${serviceName} service account`}
      confirmLabel='Add service account'
      pendingLabel='Adding…'
      pending={form.isPending}
      confirmDisabled={form.confirmDisabled}
      onConfirm={() => form.submit()}
      docsUrl={form.docsUrl}
      displayName={form.displayName}
      onDisplayNameChange={form.setDisplayName}
      displayNamePlaceholder="Defaults to the account's Atlassian display name"
      description={form.description}
      onDescriptionChange={form.setDescription}
    >
      <SelectField
        label='Authentication'
        value={form.authMethod}
        onValueChange={form.setAuthMethod}
        options={form.authMethodOptions}
      />
      {form.usesClientCredentials ? (
        <>
          <TextField
            label='Client ID'
            value={form.clientId}
            onChange={form.setClientId}
            placeholder='Paste the client ID'
            autoComplete='off'
            required
          />
          <SecretField
            label='Client secret'
            value={form.clientSecret}
            onChange={form.setClientSecret}
            placeholder='Paste the client secret'
            name='atlassian_service_account_client_secret'
            autoComplete='new-password'
            maskAsText
            required
          />
        </>
      ) : (
        <SecretField
          label='API token'
          value={form.apiToken}
          onChange={form.setApiToken}
          placeholder='Paste API token'
          name='atlassian_service_account_api_token'
          autoComplete='new-password'
          hint={form.apiTokenHint}
          maskAsText
          required
        />
      )}
      <TextField
        label='Site domain'
        value={form.domain}
        onChange={form.setDomain}
        placeholder='your-team.atlassian.net'
        autoComplete='off'
        error={form.domainError}
        required
      />
    </ServiceAccountDialog>
  )
}
