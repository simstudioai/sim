'use client'

import { SelectField, TextField } from '@sim/emcn/field'
import { SecretField } from '@sim/emcn/field/value-fields'
import { ServiceAccountDialog } from '@/app/(product)/_components/service-account-modal/service-account-dialog'
import {
  type ResourceScope,
  useDatabaseConnectionAccount,
} from '@/app/(product)/_lib/data/credentials'

interface DatabaseConnectionAccountModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  scope: ResourceScope
  /** `postgresql-service-account`, `mysql-service-account` or `mssql-service-account`. */
  serviceAccountProviderId: string
  /** Receives the saved credential id so the picker can select it. */
  onCreated: (credentialId: string) => void
  /** A saved connection the dialog replaces in place, titled Reconnect and keeping its name. */
  replacedAccount?: { credentialId?: string; displayName?: string; description?: string }
}

/**
 * Adds or reconnects a saved PostgreSQL, MySQL or SQL Server connection: host, port, database,
 * login and the provider's transport-security settings. The server proves the connection with
 * `SELECT 1` before saving it.
 */
export function DatabaseConnectionAccountModal({
  open,
  onOpenChange,
  scope,
  serviceAccountProviderId,
  onCreated,
  replacedAccount,
}: DatabaseConnectionAccountModalProps) {
  const form = useDatabaseConnectionAccount({
    open,
    scope,
    providerId: serviceAccountProviderId,
    onCreated,
    replacedAccount,
  })
  const { values, setField } = form

  return (
    <ServiceAccountDialog
      open={open}
      onOpenChange={onOpenChange}
      serviceAccountProviderId={serviceAccountProviderId}
      title={`${form.reconnecting ? 'Reconnect' : 'Add'} ${form.label} connection`}
      confirmLabel={`${form.reconnecting ? 'Reconnect' : 'Add'} connection`}
      pendingLabel='Verifying…'
      pending={form.isPending}
      confirmDisabled={form.confirmDisabled}
      onConfirm={() => form.submit()}
      docsUrl={form.docsUrl}
      displayName={values.displayName}
      onDisplayNameChange={(value) => setField('displayName', value)}
      displayNamePlaceholder='Defaults to user@host/database'
      description={values.description}
      onDescriptionChange={(value) => setField('description', value)}
    >
      <TextField
        label='Host'
        value={values.host}
        onChange={(value) => setField('host', value)}
        placeholder='db.example.com'
        autoComplete='off'
        required
      />
      <TextField
        label='Port'
        value={values.port}
        onChange={(value) => setField('port', value)}
        placeholder={form.defaultPort}
        autoComplete='off'
        error={form.portError}
        required
      />
      <TextField
        label='Database'
        value={values.database}
        onChange={(value) => setField('database', value)}
        placeholder='your_database'
        autoComplete='off'
        required
      />
      <TextField
        label='Username'
        value={values.username}
        onChange={(value) => setField('username', value)}
        placeholder={form.usernamePlaceholder}
        autoComplete='off'
        required
      />
      <SecretField
        label='Password'
        value={values.password}
        onChange={(value) => setField('password', value)}
        placeholder='Enter the database password'
        autoComplete='new-password'
        maskAsText
        required
      />
      {form.tlsFields.map((field) => (
        <SelectField
          key={field.id}
          label={field.label}
          value={values.tls[field.id] ?? field.defaultValue}
          onValueChange={(value) => form.setTls(field.id, value)}
          options={field.options}
        />
      ))}
    </ServiceAccountDialog>
  )
}
