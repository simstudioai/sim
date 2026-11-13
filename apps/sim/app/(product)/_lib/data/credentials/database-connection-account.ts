import { useState } from 'react'
import { createLogger } from '@sim/logger'
import { isApiClientError } from '@/lib/api/client/errors'
import { type ResourceScope, resourceScopeFields } from '@/lib/core/resource-scope'
import {
  type DatabaseConnectionDescriptor,
  getDatabaseConnectionDescriptor,
} from '@/lib/credentials/database-connections/descriptors'
import {
  useCreateScopedCredential,
  useUpdateScopedCredential,
} from '@/hooks/queries/scoped-credentials'

const logger = createLogger('DatabaseConnectionAccount')

const MAX_PORT = 65535

interface DatabaseConnectionDraft {
  host: string
  port: string
  database: string
  username: string
  password: string
  /** Each transport-security setting the provider stores, by its field id. */
  tls: Record<string, string>
  displayName: string
  description: string
}

type DatabaseConnectionTextField = Exclude<keyof DatabaseConnectionDraft, 'tls'>

function emptyDraft(
  descriptor: DatabaseConnectionDescriptor | undefined,
  replaced: { displayName?: string; description?: string } | undefined
): DatabaseConnectionDraft {
  return {
    host: '',
    port: descriptor ? String(descriptor.defaultPort) : '',
    database: '',
    username: '',
    password: '',
    tls: Object.fromEntries((descriptor?.tls ?? []).map((field) => [field.id, field.defaultValue])),
    displayName: replaced?.displayName ?? '',
    description: replaced?.description ?? '',
  }
}

interface UseDatabaseConnectionAccountOptions {
  open: boolean
  /** The workspace or organization that owns the credential. */
  scope: ResourceScope
  /** `postgresql-service-account`, `mysql-service-account` or `mssql-service-account`. */
  providerId: string
  onCreated: (credentialId: string) => void
  /**
   * The saved connection a reconnect replaces in place, keeping its id and members. Its name and
   * description seed the form; its stored login is never prefilled.
   */
  replacedAccount?: { credentialId?: string; displayName?: string; description?: string }
}

/**
 * Adds or reconnects a saved PostgreSQL, MySQL or SQL Server connection: host, port, database,
 * login and the provider's transport-security settings, sent as one JSON document that the server
 * proves with `SELECT 1` before storing it. `submit` rejects with a duplicate-name or verification
 * message. Each opening starts from the provider's defaults (its port and TLS settings).
 */
export function useDatabaseConnectionAccount({
  open,
  scope,
  providerId,
  onCreated,
  replacedAccount,
}: UseDatabaseConnectionAccountOptions) {
  const descriptor = getDatabaseConnectionDescriptor(providerId)
  const [draft, setDraft] = useState(() => emptyDraft(descriptor, replacedAccount))
  const [wasOpen, setWasOpen] = useState(open)
  const createCredential = useCreateScopedCredential()
  const updateCredential = useUpdateScopedCredential()

  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setDraft(emptyDraft(descriptor, replacedAccount))
  }

  const reconnectCredentialId = replacedAccount?.credentialId
  const port = draft.port.trim()
  const portIsValid = /^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= MAX_PORT
  const isPending = createCredential.isPending || updateCredential.isPending
  const confirmDisabled =
    !descriptor ||
    isPending ||
    !draft.host.trim() ||
    !portIsValid ||
    !draft.database.trim() ||
    !draft.username.trim() ||
    !draft.password

  const submit = async () => {
    if (confirmDisabled || !descriptor) return false
    const serviceAccountJson = JSON.stringify({
      host: draft.host.trim(),
      port: Number(port),
      database: draft.database.trim(),
      username: draft.username.trim(),
      password: draft.password,
      ...draft.tls,
    })
    const displayName = draft.displayName.trim() || undefined
    try {
      if (reconnectCredentialId) {
        await updateCredential.mutateAsync({
          ...resourceScopeFields(scope),
          credentialId: reconnectCredentialId,
          serviceAccountJson,
          displayName,
          description: draft.description.trim() || null,
        })
        onCreated(reconnectCredentialId)
        return undefined
      }
      const created = await createCredential.mutateAsync({
        ...resourceScopeFields(scope),
        type: 'service_account',
        providerId: descriptor.providerId,
        serviceAccountJson,
        displayName,
        description: draft.description.trim() || undefined,
      })
      onCreated(created.credential.id)
      return undefined
    } catch (error) {
      logger.error('Failed to save database connection credential', {
        service: descriptor.label,
        error,
      })
      throw new Error(
        isApiClientError(error) && error.code === 'duplicate_display_name'
          ? 'A credential with that name already exists. Choose a different display name.'
          : `Could not verify the ${descriptor.label} connection. Check the connection details, network access, and database permissions.`
      )
    }
  }

  return {
    /** The product name the dialog is titled with, such as PostgreSQL. */
    label: descriptor?.label ?? '',
    defaultPort: descriptor ? String(descriptor.defaultPort) : '',
    usernamePlaceholder: descriptor?.usernamePlaceholder ?? '',
    tlsFields: descriptor?.tls ?? [],
    values: draft,
    setField: (field: DatabaseConnectionTextField, value: string) =>
      setDraft((current) => ({ ...current, [field]: value })),
    setTls: (fieldId: string, value: string) =>
      setDraft((current) => ({ ...current, tls: { ...current.tls, [fieldId]: value } })),
    portError:
      port !== '' && !portIsValid ? `Enter a whole number from 1 to ${MAX_PORT}.` : undefined,
    reconnecting: Boolean(reconnectCredentialId),
    docsUrl: descriptor?.docsUrl,
    isPending,
    confirmDisabled,
    submit,
  }
}
