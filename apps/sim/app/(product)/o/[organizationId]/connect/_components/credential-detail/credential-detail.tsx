'use client'

import { type ReactNode, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { TextAreaField, TextField } from '@sim/emcn/field'
import { Icon } from '@sim/emcn/icon'
import { Tabs } from '@sim/emcn/tabs'
import { getErrorMessage } from '@sim/utils/errors'
import { formatDateTime } from '@sim/utils/formatting'
import { useQueryStates } from 'nuqs'
import { DirectorySubject } from '@/app/(product)/_components/resource-directory/resource-directory'
import { useSavedTokenExpiryLabel } from '@/app/(product)/_lib/data/saved-token-expiry'
import { useSettingsUnsavedGuard } from '@/app/(product)/_lib/data/settings-guard'
import type { IntegrationPerson } from '@/app/(product)/_lib/integrations/connect-model'
import { canShareCredential } from '@/app/(product)/_lib/integrations/credential-access'
import type { IntegrationCredential } from '@/app/(product)/_lib/integrations/credential-model'
import { credentialDetailParams } from '@/app/(product)/_lib/integrations/credential-navigation'
import {
  CredentialAccess,
  type CredentialAccessActions,
} from '@/app/(product)/o/[organizationId]/connect/_components/credential-access/credential-access'
import { CredentialInvite } from '@/app/(product)/o/[organizationId]/connect/_components/credential-access/credential-invite'
import styles from '@/app/(product)/o/[organizationId]/connect/_components/credential-detail/credential-detail.module.css'

interface CredentialDetailProps {
  credential: IntegrationCredential
  integrationName: string
  providerId?: string
  viewer: IntegrationPerson
  /**
   * Saves the edited name and description; a rejection's reason shows on the form, which keeps the
   * draft. Absent where nothing can rename this credential.
   */
  onSaveDetails?: (details: { displayName: string; description: string }) => Promise<void> | void
  /** The name is the key blocks reference, as a workspace secret's is: it shows but never edits. */
  fixedName?: boolean
  /** Who can be given access and the Access tab's edits; absent where nothing can change them. */
  access?: CredentialAccessActions
  onReconnect?: () => void
  onDisconnect: () => void
  fields?: ReactNode
  onReplace?: () => void
  /** The Permissions tab's content, where the account has tool policies. */
  permissions?: ReactNode
  /** The sites one grant reaches, such as an Atlassian account's Jira and Confluence sites. */
  sites?: readonly { name: string; url: string }[]
}

function siteHost(url: string) {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export function CredentialDetail({
  credential,
  integrationName,
  providerId,
  viewer,
  onSaveDetails,
  fixedName = false,
  access,
  onReconnect,
  onDisconnect,
  fields,
  onReplace,
  permissions,
  sites,
}: CredentialDetailProps) {
  const [view, setView] = useQueryStates(credentialDetailParams)
  const [saved, setSaved] = useState({
    displayName: credential.displayName,
    description: credential.description,
  })
  const [displayName, setDisplayName] = useState(saved.displayName)
  const [description, setDescription] = useState(saved.description)
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [inviting, setInviting] = useState(false)
  const expiryLabel = useSavedTokenExpiryLabel(credential.expiresAt)
  const manageable = credential.role === 'admin' && credential.scope.kind !== 'organization-managed'
  const editable = manageable && Boolean(onSaveDetails)
  const dirty = displayName !== saved.displayName || description !== saved.description
  // A rename elsewhere (another tab, a teammate) re-seeds the form unless it holds an unsaved edit.
  const [seen, setSeen] = useState({
    displayName: credential.displayName,
    description: credential.description,
  })
  if (seen.displayName !== credential.displayName || seen.description !== credential.description) {
    const latest = { displayName: credential.displayName, description: credential.description }
    setSeen(latest)
    if (!dirty && !saving) {
      setSaved(latest)
      setDisplayName(latest.displayName)
      setDescription(latest.description)
    }
  }
  function discard() {
    setDisplayName(saved.displayName)
    setDescription(saved.description)
    setError(undefined)
  }
  useSettingsUnsavedGuard({
    isDirty: editable && dirty,
    navigationBlocked: saving,
    onDiscard: discard,
  })
  const existing = new Set(
    credential.members
      .filter((member) => member.status !== 'revoked')
      .map((member) => member.userId)
  )
  const invitable = (access?.people ?? []).filter((person) => !existing.has(person.id))
  const canInvite = Boolean(access) && canShareCredential(credential) && credential.role === 'admin'
  return (
    <>
      <DirectorySubject
        leading={providerId ? <Icon providerId={providerId} /> : <Icon name='I137' />}
        title={credential.displayName}
        detail={
          credential.status === 'needs_reauth'
            ? `${credential.accountLabel ?? integrationName} · Reconnect needed`
            : (credential.accountLabel ?? integrationName)
        }
        actions={
          manageable || canInvite ? (
            <>
              {manageable && (
                <Button variant='destructive' onClick={onDisconnect}>
                  {credential.type === 'secret' ? 'Delete' : 'Disconnect'}
                </Button>
              )}
              {manageable && onReplace && (
                <Button variant='outline' onClick={onReplace}>
                  Replace value
                </Button>
              )}
              {manageable && onReconnect && (
                <Button variant='outline' onClick={onReconnect}>
                  Reconnect
                </Button>
              )}
              {canInvite && (
                <Button
                  variant='outline'
                  disabled={!invitable.length}
                  disabledReason='Everyone who can use this credential already has access.'
                  onClick={() => setInviting(true)}
                >
                  Invite
                </Button>
              )}
            </>
          ) : undefined
        }
      />
      <Tabs
        label='Credential details'
        current={
          view.credentialTab === 'permissions' && !permissions ? 'details' : view.credentialTab
        }
        onSelect={(credentialTab) => {
          if (
            credentialTab === 'details' ||
            credentialTab === 'access' ||
            credentialTab === 'permissions'
          )
            void setView({ credentialTab })
        }}
        items={[
          {
            id: 'details',
            label: 'Details',
            content: (
              <form
                className={styles.form}
                aria-label='Credential details'
                onSubmit={async (event) => {
                  event.preventDefault()
                  if (!onSaveDetails || !editable || !displayName.trim()) return
                  const next = { displayName: displayName.trim(), description: description.trim() }
                  setSaving(true)
                  try {
                    await onSaveDetails(next)
                    setSaved(next)
                    setDisplayName(next.displayName)
                    setDescription(next.description)
                    setError(undefined)
                  } catch (error) {
                    setError(getErrorMessage(error, 'Could not save this credential.'))
                  } finally {
                    setSaving(false)
                  }
                }}
              >
                <TextField
                  label='Credential ID'
                  placeholder='Credential ID'
                  value={credential.id}
                  viewOnly
                />
                <TextField
                  label={fixedName ? 'Name' : 'Display name'}
                  placeholder={`${integrationName} connection`}
                  value={displayName}
                  onChange={setDisplayName}
                  maxLength={255}
                  required
                  viewOnly={!editable || fixedName}
                  error={error}
                />
                {/* A description the viewer cannot write shows only when there is one to read. */}
                {(editable || description) && (
                  <TextAreaField
                    label='Description'
                    placeholder='What will you use this connection for?'
                    value={description}
                    onChange={setDescription}
                    maxLength={500}
                    viewOnly={!editable}
                    optional
                  />
                )}
                {credential.instanceUrl && (
                  <TextField
                    label={
                      credential.instanceLabel ??
                      (credential.providerId === 'microsoft-dataverse'
                        ? 'Environment URL'
                        : 'GitLab instance')
                    }
                    placeholder='Connection URL'
                    value={credential.instanceUrl}
                    viewOnly
                  />
                )}
                {credential.expiresAt && (
                  <TextField
                    label='Token expiry'
                    placeholder='Token expiry'
                    value={`${formatDateTime(new Date(credential.expiresAt), 'UTC')} · ${expiryLabel}`}
                    viewOnly
                  />
                )}
                {sites && sites.length > 0 && (
                  <TextAreaField
                    label='Sites'
                    placeholder='Sites'
                    value={sites.map((site) => `${site.name} (${siteHost(site.url)})`).join('\n')}
                    viewOnly
                  />
                )}
                {fields}
                {credential.scope.kind === 'organization-managed' && (
                  <p className={styles.managed}>Managed by {credential.scope.name}</p>
                )}
                {editable && (
                  <div className={styles.actions}>
                    <Button disabled={saving || !dirty} onClick={discard}>
                      Cancel
                    </Button>
                    <Button
                      variant='primary'
                      submit
                      disabled={saving || !dirty || !displayName.trim()}
                    >
                      {saving ? 'Saving…' : 'Save'}
                    </Button>
                  </div>
                )}
              </form>
            ),
          },
          {
            id: 'access',
            label: 'Access',
            content: <CredentialAccess credential={credential} viewer={viewer} access={access} />,
          },
          ...(permissions
            ? [{ id: 'permissions', label: 'Permissions', content: permissions }]
            : []),
        ]}
      />
      {inviting && access && (
        <CredentialInvite
          people={invitable}
          onClose={() => setInviting(false)}
          onAdd={(people, role) => {
            const ids = new Set(people.map((person) => person.id))
            access.onChange({
              ...credential,
              members: [
                ...credential.members.filter((member) => !ids.has(member.userId)),
                ...people.map((person) => ({
                  ...person,
                  userId: person.id,
                  role,
                  roleSource: 'explicit' as const,
                  explicitAdmin: role === 'admin',
                  status: 'active' as const,
                })),
              ],
            })
            setInviting(false)
          }}
        />
      )}
    </>
  )
}
