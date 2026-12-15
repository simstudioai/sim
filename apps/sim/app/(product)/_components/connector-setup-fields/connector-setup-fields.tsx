'use client'

import { Checkbox } from '@sim/emcn/checkbox'
import { Collapsible } from '@sim/emcn/collapsible'
import { SelectField } from '@sim/emcn/field'
import { DetailsField } from '@sim/emcn/field/details-field'
import { FailureNotice } from '@sim/emcn/status'
import {
  ConnectorAccessField,
  ContentCredentialField,
  type CredentialPickerAction,
} from '@/app/(product)/_components/connector-access-field/connector-access-field'
import { ConnectorApiKeyField } from '@/app/(product)/_components/connector-api-key-field/connector-api-key-field'
import { ConnectorFields } from '@/app/(product)/_components/connector-fields/connector-fields'
import styles from '@/app/(product)/_components/connector-setup-fields/connector-setup-fields.module.css'
import { GitHubConnectionField } from '@/app/(product)/_components/github-connection-field/github-connection-field'
import {
  GitLabPermissionUploads,
  GitLabTokenChoice,
} from '@/app/(product)/_components/gitlab-permissions/gitlab-permissions'
import { OAuthConnectModal } from '@/app/(product)/_components/oauth-connect-modal/oauth-connect-modal'
import { ServiceAccountModal } from '@/app/(product)/_components/service-account-modal/service-account-modal'
import { SyncFrequencyField } from '@/app/(product)/_components/sync-frequency-field/sync-frequency-field'
import {
  type AddConnectorForm,
  type ConnectorConfigField,
  getCanonicalScopesForProvider,
} from '@/app/(product)/_lib/data/knowledge/connectors'

const CONNECT_NEW = '__connect_new__'
const ADD_SERVICE_ACCOUNT = '__service_account__'

interface ConnectorSetupProps {
  form: AddConnectorForm
}

/**
 * A new connector's configuration, as a knowledge base's Add source dialog and an organization's
 * Search source setup both draw it: how it connects and authenticates, the account it syncs with,
 * what it syncs, its metadata tags and how often it runs. Connecting a new account or adding a
 * service account opens over it through `ConnectorSetupDialogs`.
 */
export function ConnectorSetupFields({ form }: ConnectorSetupProps) {
  const meta = form.connectorConfig
  if (!meta) return null
  const members = form.isMembersMode
  const disabled = form.creating
  const options = form.credentials.map((credential) => ({
    value: credential.id,
    label: credential.name || credential.provider,
  }))
  const pickerActions = (
    connectLabel: string,
    target: 'account' | 'content'
  ): CredentialPickerAction[] => [
    ...(form.canConnectOAuth
      ? [{ value: CONNECT_NEW, label: connectLabel, onSelect: form.connectAccount }]
      : []),
    ...(form.serviceAccount
      ? [
          {
            value: ADD_SERVICE_ACCOUNT,
            label: form.serviceAccount.label,
            onSelect: () => form.setServiceAccountFor(target),
          },
        ]
      : []),
  ]
  const accountActions = pickerActions(
    form.credentials.length > 0
      ? `Connect another ${meta.name} account`
      : `Connect ${meta.name} account`,
    'account'
  )
  const accountsFailed = Boolean(form.credentialsQuery.error) && form.rawCredentials.length === 0
  const accountsFailure = (
    <FailureNotice
      message='Could not load accounts.'
      retrying={form.credentialsQuery.isFetching}
      onRetry={() => void form.credentialsQuery.refetch()}
    />
  )
  const contentCredentialField =
    members && meta.supportsSeparateContentCredential && !form.canSetUpGitHubInstallation ? (
      <>
        <ContentCredentialField
          credentialId={form.contentCredentialId}
          onChange={form.setContentCredentialId}
          options={options}
          actions={pickerActions(`Connect ${meta.name} account`, 'content')}
          disabled={disabled || form.credentialsQuery.isLoading}
        />
        {!form.showCredentialPicker && accountsFailed && accountsFailure}
      </>
    ) : null
  const tagDefinitions = meta.tagDefinitions ?? []
  const hasMore =
    form.hasOptionalSetupFields || Boolean(contentCredentialField) || tagDefinitions.length > 0
  const fields = (isFieldVisible: (field: ConnectorConfigField) => boolean) => (
    <ConnectorFields
      scope={form.scope}
      accessMode={form.accessMode}
      connectorConfig={meta}
      sourceConfig={form.config.sourceConfig}
      selectionLabels={form.config.selectionLabels}
      credentialId={
        form.canSetUpGitHubInstallation ? form.contentCredentialId : form.credentialId
      }
      credentialType={form.credentials.find((item) => item.id === form.credentialId)?.type}
      canonicalGroups={form.config.canonicalGroups}
      canonicalModes={form.config.canonicalModes}
      isFieldVisible={(field) =>
        form.isFieldVisible(field) && !form.hiddenCapFieldIds.has(field.id) && isFieldVisible(field)
      }
      onFieldChange={form.config.handleFieldChange}
      onToggleCanonicalMode={form.config.toggleCanonicalMode}
      disabled={disabled}
    />
  )
  const syncFrequency = !form.isSearchIndex && (
    <SyncFrequencyField
      value={form.syncInterval}
      onChange={form.setSyncInterval}
      accessMode={form.accessMode}
      hasContentCredential={Boolean(form.contentCredentialId)}
      csvPermissions={form.showGitLabPermissions && form.gitlabPermissions.mode === 'csv'}
      hasMaxAccess={form.hasMaxAccess}
      disabled={disabled}
    />
  )

  return (
    <>
      {form.showGitLabPermissions && (
        <GitLabTokenChoice form={form.gitlabPermissions} disabled={disabled} />
      )}
      {form.availability.error && (
        <FailureNotice
          message='Could not load connection availability.'
          retrying={form.availability.isFetching}
          onRetry={form.availability.refetch}
        />
      )}
      {(form.slackSetupRequired ||
        (!form.accessLocked && (form.memberAccessAvailable || form.mirroredAccessAvailable))) && (
        <ConnectorAccessField
          scope={form.scope}
          connectorConfig={meta}
          accessMode={form.accessMode}
          onChange={form.setAccessMode}
          canAdmin={form.canAdmin}
          locked={form.accessLocked}
          allowMembers={form.allowMembers}
          allowAdmin={form.allowAdmin}
          allowWorkspace={!form.isSearchIndex}
          disabled={disabled}
          onSetupNavigate={form.saveDraft}
        />
      )}
      {!form.slackSetupRequired && (
        <>
          {form.apiKeyConfig &&
            (form.savedCredentialConfig || (meta.auth.mode === 'oauth' && !members)) && (
              <SelectField
                label='Authentication'
                value={form.isApiKeyMode ? 'apiKey' : 'oauth'}
                disabled={disabled}
                onValueChange={(value) => {
                  form.setUseApiKey(value === 'apiKey')
                  form.setApiKey('')
                  form.setSelectedCredentialId(null)
                }}
                options={[
                  { value: 'apiKey', label: form.apiKeyConfig.label || 'API key' },
                  {
                    value: 'oauth',
                    label: form.savedCredentialConfig?.label ?? 'Connected account',
                  },
                ]}
              />
            )}
          {form.isApiKeyMode ? (
            <ConnectorApiKeyField
              workspaceId={form.scope.kind === 'workspace' ? form.scope.workspaceId : undefined}
              label={form.apiKeyConfig?.label || 'API key'}
              placeholder={form.apiKeyConfig?.placeholder || 'Enter API key'}
              value={form.apiKey}
              onChange={form.setApiKey}
              optional={meta.auth.mode === 'apiKey' && meta.auth.optional === true}
              required={!(meta.auth.mode === 'apiKey' && meta.auth.optional === true)}
              disabled={disabled}
            />
          ) : form.showCredentialPicker ? (
            accountsFailed ? (
              accountsFailure
            ) : (
              <SelectField
                label={
                  members
                    ? 'Account for browsing'
                    : form.canConnectOAuth
                      ? 'Account'
                      : (form.savedCredentialConfig?.label ?? 'Service account')
                }
                value={form.credentialId ?? undefined}
                placeholder={
                  form.canConnectOAuth
                    ? `Select ${meta.name} account`
                    : form.savedCredentialConfig
                      ? 'Select a credential'
                      : 'Select a service account'
                }
                disabled={
                  disabled || !form.availability.isReady || form.credentialsQuery.isLoading
                }
                hint={
                  accountActions.length === 0 && options.length === 0
                    ? `Add a ${meta.name} service account on the Connect page, then return here to select it.`
                    : undefined
                }
                onValueChange={(value) => {
                  const action = accountActions.find((entry) => entry.value === value)
                  if (action) action.onSelect()
                  else form.setSelectedCredentialId(value)
                }}
                options={[
                  ...options,
                  ...accountActions.map(({ value, label }) => ({ value, label })),
                ]}
              />
            )
          ) : null}
          {form.canSetUpGitHubInstallation && (
            <GitHubConnectionField
              installations={form.installations}
              credentialId={form.contentCredentialId}
              error={form.credentialsQuery.error}
              isLoading={form.credentialsQuery.isLoading}
              isFetching={form.credentialsQuery.isFetching}
              onRetry={() => void form.credentialsQuery.refetch()}
              onConnect={() =>
                void form.githubSetup.connect(form.installations.length ? 'install' : undefined)
              }
              connecting={form.githubSetup.pending}
              connectionError={form.githubSetup.error}
              onCancel={form.githubSetup.cancel}
              onCheckConnection={() => void form.githubSetup.checkConnection()}
              isChecking={form.githubSetup.isChecking}
              onChange={form.selectInstallation}
              disabled={disabled}
            />
          )}
          {!form.isSearchIndex && contentCredentialField}
          {fields((field) => !form.isOptionalSetupField(field))}
          {form.showGitLabPermissions && (
            <GitLabPermissionUploads form={form.gitlabPermissions} disabled={disabled} />
          )}
          {hasMore && (
            <Collapsible
              label={
                form.isSearchIndex || form.hasOptionalSetupFields
                  ? 'More options'
                  : 'Document details (optional)'
              }
              open={form.showMore}
              onOpenChange={form.setShowMore}
            >
              <div className={styles.more}>
                {form.isSearchIndex && contentCredentialField}
                {form.hasOptionalSetupFields && fields(form.isOptionalSetupField)}
                {tagDefinitions.length > 0 && (
                  <DetailsField label='Metadata tags'>
                    <div className={styles.tags}>
                      {tagDefinitions.map((tag) => (
                        <Checkbox
                          key={tag.id}
                          label={tag.displayName}
                          disabled={disabled}
                          checked={!form.disabledTagIds.has(tag.id)}
                          onCheckedChange={(checked) =>
                            form.setDisabledTagIds((previous) => {
                              const next = new Set(previous)
                              if (checked) next.delete(tag.id)
                              else next.add(tag.id)
                              return next
                            })
                          }
                        />
                      ))}
                    </div>
                  </DetailsField>
                )}
                {form.hasOptionalSetupFields && syncFrequency}
              </div>
            </Collapsible>
          )}
          {!form.hasOptionalSetupFields && syncFrequency}
        </>
      )}
    </>
  )
}

/**
 * The dialogs a new connector's form opens over itself: the provider sign-in that connects an
 * account (which returns to the form with its draft), and the service account setup.
 */
export function ConnectorSetupDialogs({ form }: ConnectorSetupProps) {
  const meta = form.connectorConfig
  if (!meta) return null
  return (
    <>
      {form.connecting && form.providerId && (
        <OAuthConnectModal
          open
          onOpenChange={(open) => {
            if (!open) form.setConnecting(false)
          }}
          mode='connect'
          scope={form.scope}
          providerId={form.providerId}
          serviceName={meta.name}
          docsUrl={form.docsUrl}
          requiredScopes={getCanonicalScopesForProvider(form.providerId)}
          returnTo={{
            origin: 'kb-connectors',
            knowledgeBaseId: form.knowledgeBaseId,
            connectorType: form.selectedType ?? undefined,
            sourceAccess: form.isMembersMode ? 'members' : undefined,
          }}
          onBeforeRedirect={form.saveDraft}
        />
      )}
      {form.serviceAccountFor && form.serviceAccount && (
        <ServiceAccountModal
          open
          onOpenChange={(open) => {
            if (!open) form.setServiceAccountFor(null)
          }}
          scope={form.scope}
          serviceAccountProviderId={form.serviceAccount.serviceAccountProviderId}
          serviceName={form.serviceAccount.serviceName}
          atlassianProduct={form.serviceAccount.atlassianProduct}
          atlassianSetupGuideUrl={form.serviceAccount.atlassianSetupGuideUrl}
          onCreated={form.serviceAccountAdded}
        />
      )}
    </>
  )
}
