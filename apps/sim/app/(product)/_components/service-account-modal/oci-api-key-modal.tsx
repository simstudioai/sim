'use client'

import { TextAreaField, TextField } from '@sim/emcn/field'
import { SecretField } from '@sim/emcn/field/value-fields'
import { ServiceAccountDialog } from '@/app/(product)/_components/service-account-modal/service-account-dialog'
import { type ResourceScope, useOciApiKey } from '@/app/(product)/_lib/data/credentials'

interface OciApiKeyModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  scope: ResourceScope
  serviceAccountProviderId: string
  /** The vendor the setup is titled with (family name, e.g. "Oracle Cloud"). */
  serviceName: string
  /** Receives the new credential id so the picker can select it. */
  onCreated: (credentialId: string) => void
}

/**
 * Adds an Oracle Cloud API signing key: tenancy and user OCIDs, fingerprint, PEM private key with
 * its optional passphrase, and region. The server checks the key against OCI before storing it.
 */
export function OciApiKeyModal({
  open,
  onOpenChange,
  scope,
  serviceAccountProviderId,
  serviceName,
  onCreated,
}: OciApiKeyModalProps) {
  const form = useOciApiKey({ open, scope, onCreated })
  const { values, setField } = form

  return (
    <ServiceAccountDialog
      open={open}
      onOpenChange={onOpenChange}
      serviceAccountProviderId={serviceAccountProviderId}
      title={`Add ${serviceName} API key`}
      confirmLabel='Add API key'
      pendingLabel='Adding…'
      pending={form.isPending}
      confirmDisabled={form.confirmDisabled}
      onConfirm={() => form.submit()}
      docsUrl={form.docsUrl}
      displayName={values.displayName}
      onDisplayNameChange={(value) => setField('displayName', value)}
      displayNamePlaceholder='Defaults to the OCI user OCID'
      description={values.description}
      onDescriptionChange={(value) => setField('description', value)}
    >
      <TextField
        label='Tenancy OCID'
        value={values.tenancyOcid}
        onChange={(value) => setField('tenancyOcid', value)}
        placeholder='ocid1.tenancy.oc1..'
        autoComplete='off'
        required
      />
      <TextField
        label='User OCID'
        value={values.userOcid}
        onChange={(value) => setField('userOcid', value)}
        placeholder='ocid1.user.oc1..'
        autoComplete='off'
        required
      />
      <TextField
        label='Fingerprint'
        value={values.fingerprint}
        onChange={(value) => setField('fingerprint', value)}
        placeholder='00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff'
        autoComplete='off'
        required
      />
      <TextAreaField
        label='Private key'
        value={values.privateKey}
        onChange={(value) => setField('privateKey', value)}
        placeholder='-----BEGIN PRIVATE KEY-----'
        autoComplete='off'
        spellCheck={false}
        defaultSize='expanded'
        required
      />
      <SecretField
        label='Private-key passphrase'
        value={values.privateKeyPassphrase}
        onChange={(value) => setField('privateKeyPassphrase', value)}
        placeholder='Optional'
        autoComplete='new-password'
        optional
      />
      <TextField
        label='Region'
        value={values.region}
        onChange={(value) => setField('region', value)}
        placeholder='us-ashburn-1'
        autoComplete='off'
        required
      />
    </ServiceAccountDialog>
  )
}
