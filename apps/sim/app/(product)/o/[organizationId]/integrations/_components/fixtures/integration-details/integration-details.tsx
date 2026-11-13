'use client'

import { type ComponentProps, useState, useTransition } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { Menu } from '@sim/emcn/menu'
import { generateId } from '@sim/utils/id'
import { useQueryStates } from 'nuqs'
import { DirectoryBack } from '@/app/(product)/_components/resource-directory/resource-directory'
import type { IntegrationCatalogEntry } from '@/app/(product)/_lib/integrations/catalog-model'
import type {
  IntegrationCenterData,
  IntegrationPerson,
  IntegrationResource,
} from '@/app/(product)/_lib/integrations/center-model'
import { validCredentialMembers } from '@/app/(product)/_lib/integrations/credential-access'
import type {
  CredentialConnection,
  IntegrationCredential,
} from '@/app/(product)/_lib/integrations/credential-model'
import {
  clearCredentialView,
  credentialParams,
} from '@/app/(product)/_lib/integrations/credential-navigation'
import type { OrganizationIntegration } from '@/app/(product)/_lib/integrations/fixture-model'
import {
  type ManualCredential,
  manualCredentialAccess,
} from '@/app/(product)/_lib/integrations/manual-secret'
import { CredentialConnect } from '@/app/(product)/o/[organizationId]/integrations/_components/credential-connect/credential-connect'
import type { CredentialDraft } from '@/app/(product)/o/[organizationId]/integrations/_components/credential-connect/types'
import { CredentialDetail } from '@/app/(product)/o/[organizationId]/integrations/_components/credential-detail/credential-detail'
import { CredentialList } from '@/app/(product)/o/[organizationId]/integrations/_components/credential-list/credential-list'
import { FixtureToolPermissions } from '@/app/(product)/o/[organizationId]/integrations/_components/fixtures/tool-permissions/tool-permissions'
import { IntegrationCapabilities } from '@/app/(product)/o/[organizationId]/integrations/_components/integration-capabilities/integration-capabilities'
import { ManualCredentialDetail } from '@/app/(product)/o/[organizationId]/integrations/_components/manual-credential-detail/manual-credential-detail'
import { ProviderHeading } from '@/app/(product)/o/[organizationId]/integrations/_components/provider-heading/provider-heading'
import { ResourceEditor } from '@/app/(product)/o/[organizationId]/integrations/_components/resource-editor/resource-editor'

interface IntegrationDetailsProps {
  integration: OrganizationIntegration
  /**
   * Where Back leads from each view. This component decides which credential is open, so it also
   * names the way back, and the label can never describe a view the page is no longer showing.
   */
  backHrefs: { integrations: string; credentials: string; app: string }
  onChange: (next: OrganizationIntegration) => void
  knownCredentials: readonly IntegrationCredential[]
  organization: { id: string; name: string }
  viewer: IntegrationPerson
  eligiblePeople: readonly IntegrationPerson[]
  workspaces: readonly { id: string; name: string; memberIds: readonly string[] }[]
  catalog?: IntegrationCatalogEntry | null
  library: {
    data: IntegrationCenterData
    save: (resource: IntegrationResource) => void
    remove: (id: string) => void
    leave: (id: string) => void
  }
}

export function IntegrationDetails({
  integration,
  backHrefs,
  onChange,
  knownCredentials,
  organization,
  viewer,
  eligiblePeople,
  workspaces,
  catalog,
  library,
}: IntegrationDetailsProps) {
  const [view, setView] = useQueryStates(credentialParams)
  const [isOpening, startOpening] = useTransition()
  const [enrollment, setEnrollment] = useState<{
    connection: CredentialConnection
    credential?: IntegrationCredential
  } | null>(null)
  const [disconnecting, setDisconnecting] = useState<IntegrationCredential | null>(null)
  const [creatingSecret, setCreatingSecret] = useState(false)
  const manualCredentials = library.data.resources.filter(
    (resource): resource is ManualCredential =>
      resource.kind === 'credential' && resource.appId === integration.providerId
  )
  const selectedSecret = !isOpening
    ? manualCredentials.find((resource) => resource.id === view.credential)
    : undefined
  const selected = isOpening
    ? undefined
    : integration.credentials.find((credential) => credential.id === view.credential)
  const back: ComponentProps<typeof DirectoryBack> = !(selectedSecret || selected)
    ? { href: backHrefs.integrations }
    : view.credentialFrom === 'credentials'
      ? { href: backHrefs.credentials }
      : {
          href: backHrefs.app,
          onNavigate: (event) => {
            event.preventDefault()
            void setView(
              { ...clearCredentialView, credential: null },
              { history: 'push', scroll: false }
            )
          },
        }
  const connections = catalog?.connections ?? []
  // An app the catalog lists no connection for takes a saved key instead (L429), as on live data.
  const connectOptions = !integration.canAddCredential
    ? []
    : connections.length
      ? connections.map((connection) => ({
          id: connection.id,
          label: connection.label,
          onSelect: () => setEnrollment({ connection }),
        }))
      : [{ id: 'manual', label: 'Add API key', onSelect: () => setCreatingSecret(true) }]
  const selectedScope = selected?.scope
  const workspace =
    selectedScope?.kind === 'workspace'
      ? workspaces.find((entry) => entry.id === selectedScope.id)
      : undefined
  const allowedPeople = workspace
    ? eligiblePeople.filter((person) => workspace.memberIds.includes(person.id))
    : selectedScope?.kind === 'organization'
      ? eligiblePeople
      : []
  function canReconnect(credential: IntegrationCredential) {
    if (credential.providerId === 'microsoft-dataverse' && !credential.instanceUrl) return false
    return (
      credential.role === 'admin' &&
      credential.scope.kind !== 'organization-managed' &&
      credential.canReconnect &&
      connections.some(
        (entry) => entry.providerId === credential.providerId && entry.kind === credential.type
      )
    )
  }
  function open(credential: IntegrationCredential) {
    startOpening(async () => {
      await setView({})
      await setView(
        { ...clearCredentialView, credential: credential.id },
        { history: 'push', scroll: false }
      )
    })
  }
  function save(credential: IntegrationCredential) {
    const current = integration.credentials.find((entry) => entry.id === credential.id)
    if (!current || current.role !== 'admin' || current.scope.kind === 'organization-managed')
      return
    if (!validCredentialMembers(current, credential.members)) return
    if (current.displayName !== credential.displayName) assertAvailableName(credential)
    onChange({
      ...integration,
      credentials: integration.credentials.map((entry) =>
        entry.id === credential.id ? credential : entry
      ),
    })
  }
  function assertAvailableName(credential: IntegrationCredential) {
    const scope = credential.scope
    if (
      (credential.type !== 'oauth' && credential.type !== 'service_account') ||
      (scope.kind !== 'workspace' && scope.kind !== 'organization')
    )
      return
    if (
      knownCredentials.some(
        (entry) =>
          entry.id !== credential.id &&
          entry.type === credential.type &&
          entry.scope.kind === scope.kind &&
          entry.scope.id === scope.id &&
          (credential.type === 'oauth'
            ? entry.displayName.trim().toLowerCase() === credential.displayName.trim().toLowerCase()
            : entry.providerId === credential.providerId &&
              entry.displayName === credential.displayName)
      )
    )
      throw new Error(`A credential with this display name already exists in this ${scope.kind}.`)
  }
  function remove(credential: IntegrationCredential) {
    const current = integration.credentials.find((entry) => entry.id === credential.id)
    if (!current || current.role !== 'admin' || current.scope.kind === 'organization-managed')
      return
    commitRemoval(current)
  }
  function commitRemoval(credential: IntegrationCredential) {
    onChange({
      ...integration,
      credentials: integration.credentials.filter((entry) => entry.id !== credential.id),
    })
    if (selected?.id === credential.id) void setView({ ...clearCredentialView, credential: null })
  }
  function leave(credential: IntegrationCredential) {
    const current = integration.credentials.find((entry) => entry.id === credential.id)
    if (!current || (current.scope.kind !== 'workspace' && current.scope.kind !== 'organization'))
      return
    const members = current.members.filter((member) => member.status === 'active')
    const member = members.find((entry) => entry.userId === viewer.id)
    if (
      !member ||
      member.roleSource !== 'explicit' ||
      (member.explicitAdmin && members.filter((entry) => entry.explicitAdmin).length <= 1)
    )
      return
    commitRemoval(current)
  }
  function reconnect(credential: IntegrationCredential) {
    if (!canReconnect(credential)) return
    const connection = connections.find(
      (entry) => entry.providerId === credential.providerId && entry.kind === credential.type
    )
    if (connection) setEnrollment({ connection, credential })
  }
  function connect(draft: CredentialDraft) {
    if (!enrollment || (!enrollment.credential && !integration.canAddCredential)) return
    if (enrollment.credential) {
      const current = integration.credentials.find(
        (entry) => entry.id === enrollment.credential?.id
      )
      if (!current) return
      save({
        ...current,
        displayName: draft.displayName,
        description: draft.description,
        accountLabel: draft.accountLabel ?? current.accountLabel,
        status: 'active',
      })
      setEnrollment(null)
      return
    }
    const credential: IntegrationCredential = {
      id: generateId(),
      appId: integration.providerId,
      providerId: enrollment.connection.providerId,
      type: enrollment.connection.kind,
      displayName: draft.displayName,
      description: draft.description,
      accountLabel: draft.accountLabel,
      instanceUrl: draft.instanceUrl,
      role: 'admin',
      status: 'active',
      canReconnect: true,
      scope: enrollment.connection.personalOnly
        ? { kind: 'personal', ownerId: viewer.id }
        : { kind: 'organization', id: organization.id, name: organization.name },
      members: [
        {
          ...viewer,
          userId: viewer.id,
          role: 'admin',
          roleSource: 'explicit',
          explicitAdmin: true,
          status: 'active',
        },
      ],
    }
    assertAvailableName(credential)
    onChange({ ...integration, credentials: [...integration.credentials, credential] })
    setEnrollment(null)
  }
  return (
    <>
      <DirectoryBack href={back.href} onNavigate={back.onNavigate} />
      {selectedSecret ? (
        <ManualCredentialDetail
          key={selectedSecret.id}
          resource={selectedSecret}
          data={library.data}
          appName={integration.name}
          onSave={library.save}
          onRemove={() => {
            library.remove(selectedSecret.id)
            void setView({ ...clearCredentialView, credential: null })
          }}
          onLeave={() => {
            library.leave(selectedSecret.id)
            void setView({ ...clearCredentialView, credential: null })
          }}
        />
      ) : selected ? (
        <CredentialDetail
          key={selected.id}
          credential={selected}
          integrationName={integration.name}
          providerId={integration.providerId}
          viewer={viewer}
          onSaveDetails={(details) => save({ ...selected, ...details })}
          access={{ people: allowedPeople, onChange: save, onLeave: () => leave(selected) }}
          onReconnect={canReconnect(selected) ? () => reconnect(selected) : undefined}
          onDisconnect={() => setDisconnecting(selected)}
          permissions={
            selected.permissions && (
              <FixtureToolPermissions
                account={selected}
                permissions={selected.permissions}
                readOnly={
                  selected.role !== 'admin' || selected.scope.kind === 'organization-managed'
                }
                onChange={(permissions) => save({ ...selected, permissions })}
              />
            )
          }
        />
      ) : (
        <>
          <ProviderHeading
            name={integration.name}
            description={integration.description}
            providerId={integration.providerId}
          />
          <CredentialList
            providerId={integration.providerId}
            credentials={[
              ...integration.credentials,
              ...manualCredentials.map((resource) =>
                manualCredentialAccess(resource, library.data)
              ),
            ]}
            onOpen={open}
            actions={
              <>
                <Button iconLeft='I082' href={integration.setupGuideUrl}>
                  Docs
                </Button>
                {connectOptions.length === 1 ? (
                  <Button variant='outline' onClick={connectOptions[0].onSelect}>
                    Connect
                  </Button>
                ) : (
                  <Menu
                    label='Connect'
                    triggerSize='default'
                    triggerVariant='outline'
                    icon={null}
                    disabled={!connectOptions.length}
                    disabledReason='Your organization manages this integration.'
                    actions={connectOptions}
                  />
                )}
              </>
            }
          />
          {catalog && (
            <IntegrationCapabilities
              catalog={catalog}
              providerId={integration.providerId}
              data={library.data}
              onSave={library.save}
              onRemove={library.remove}
            />
          )}
        </>
      )}
      {creatingSecret && (
        <ResourceEditor
          kind='credential'
          appId={integration.providerId}
          apps={[{ id: integration.providerId, name: integration.name }]}
          data={library.data}
          onSave={library.save}
          onClose={() => setCreatingSecret(false)}
        />
      )}
      {enrollment && (
        <CredentialConnect
          key={`connect:${enrollment.credential?.id ?? enrollment.connection.id}`}
          integrationName={integration.name}
          connection={enrollment.connection}
          access={integration.searchReads}
          initial={enrollment.credential}
          onClose={() => setEnrollment(null)}
          onSubmit={connect}
        />
      )}
      <AlertDialog
        target={disconnecting}
        onClose={() => setDisconnecting(null)}
        title={(credential) => `Disconnect ${credential.displayName}`}
        description='People and workflows using this credential will lose access.'
        confirmLabel='Disconnect'
        pendingLabel='Disconnecting…'
        onConfirm={remove}
      />
    </>
  )
}
