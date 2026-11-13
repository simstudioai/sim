'use client'

import { Dialog } from '@sim/emcn/dialog'
import { SelectField, TextAreaField, TextField } from '@sim/emcn/field'
import { SecretField } from '@sim/emcn/field/value-fields'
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
  const docsUrl = form.docsUrl
  const verb = form.reconnecting ? 'Reconnect' : 'Add'

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`${verb} ${form.label} connection`}
      confirmLabel={form.isPending ? 'Verifying…' : `${verb} connection`}
      confirmDisabled={form.confirmDisabled}
      pending={form.isPending}
      onConfirm={() => form.submit()}
      footerStartAction={
        docsUrl
          ? {
              label: 'Setup guide',
              variant: 'default',
              onClick: () => window.open(docsUrl, '_blank', 'noopener,noreferrer'),
            }
          : undefined
      }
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
      <TextField
        label='Display name'
        value={values.displayName}
        onChange={(value) => setField('displayName', value)}
        placeholder='Defaults to user@host/database'
        autoComplete='off'
        optional
      />
      <TextAreaField
        label='Description'
        value={values.description}
        onChange={(value) => setField('description', value)}
        placeholder='Optional description'
        maxLength={500}
        optional
      />
    </Dialog>
  )
}
