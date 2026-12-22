'use client'

import { Button } from '@sim/emcn/button'
import { SelectField } from '@sim/emcn/field'
import { SecretField } from '@sim/emcn/field/value-fields'
import { FailureNotice, InlineNotice } from '@sim/emcn/status'
import {
  ConnectorAccessField,
  ContentCredentialField,
  credentialActionOptions,
} from '@/app/(product)/_components/connector-access-field/connector-access-field'
import { ConnectorFields } from '@/app/(product)/_components/connector-fields/connector-fields'
import { ConnectorMark } from '@/app/(product)/_components/connector-mark/connector-mark'
import styles from '@/app/(product)/_components/connector-settings-fields/connector-settings-fields.module.css'
import { GitHubConnectionField } from '@/app/(product)/_components/github-connection-field/github-connection-field'
import {
  GitLabDiscoveryProgress,
  GitLabPermissionUploads,
  GitLabTokenChoice,
} from '@/app/(product)/_components/gitlab-permissions/gitlab-permissions'
import { ServiceAccountModal } from '@/app/(product)/_components/service-account-modal/service-account-modal'
import { SyncFrequencyField } from '@/app/(product)/_components/sync-frequency-field/sync-frequency-field'
import {
  CONNECTOR_SWITCH_NOTICE,
  type ConnectorConfigField,
  type ConnectorSettingsForm,
} from '@/app/(product)/_lib/data/knowledge/connectors'

const ADD_SERVICE_ACCOUNT = '__service_account__'

interface ConnectorSettingsFieldsProps {
  form: ConnectorSettingsForm
  /** Shows the settings to a viewer who cannot change them. */
  disabled?: boolean
}

/**
 * An existing connector's editable settings, as a knowledge base's connector dialog and an
 * organization's Search source page both draw them: its GitLab permissions, how it connects and
 * which account it syncs as (applied on their own), what it syncs and how often. Stored
 * credentials are never shown.
 */
export function ConnectorSettingsFields({ form, disabled }: ConnectorSettingsFieldsProps) {
  const meta = form.connectorConfig
  const busy = disabled || form.saving
  const mark = meta && <ConnectorMark type={meta.id} />
  const accounts = form.credentialOptions.map((option) => ({ ...option, leading: mark }))
  /** Nothing to sync as and nothing to add here, which the Connect page has to settle first. */
  const noAccounts =
    !form.requiresServiceAccount &&
    !form.serviceAccount &&
    !form.credentialsQuery.isLoading &&
    accounts.length === 0
  const fields = (isFieldVisible: (field: ConnectorConfigField) => boolean) =>
    meta && (
      <ConnectorFields
        scope={form.scope}
        accessMode={form.accessMode}
        connectorConfig={meta}
        sourceConfig={form.config.sourceConfig}
        selectionLabels={form.config.selectionLabels}
        credentialId={form.selectorCredentialId}
        credentialType={form.selectorCredentialType}
        canonicalGroups={form.config.canonicalGroups}
        canonicalModes={form.config.canonicalModes}
        isFieldVisible={(field) =>
          form.config.isFieldVisible(field) &&
          !form.hiddenCapFieldIds.has(field.id) &&
          isFieldVisible(field)
        }
        onFieldChange={form.config.handleFieldChange}
        disabled={busy}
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
      disabled={busy}
    />
  )
  const applyButton = (label: string, pendingLabel: string) => (
    <Button
      variant='outline'
      disabled={!form.accessComplete || busy}
      onClick={() => void form.applyAccess()}
    >
      {form.switchingAccess ? pendingLabel : label}
    </Button>
  )
  const accessFooter = form.canReenableMemberSync ? (
    <div className={styles.apply}>
      {applyButton('Re-enable per-member sync', 'Re-enabling…')}
      <p className={styles.note} data-type='T052'>
        Members and their documents are kept; the next sync restores their access.
      </p>
    </div>
  ) : form.accessDirty && (!form.isContentCredentialChange || form.syncsPerMember) ? (
    <div className={styles.apply}>
      <span className={styles.buttons}>
        {applyButton(
          form.isContentCredentialChange ? 'Change indexing account' : 'Apply connection method',
          'Switching…'
        )}
        <Button disabled={busy} onClick={form.resetAccess}>
          {form.accessSetupHint ? 'Edit settings' : 'Discard'}
        </Button>
      </span>
      <p className={styles.note} data-type='T052'>
        {form.accessSetupHint ??
          (form.isContentCredentialChange
            ? 'The next sync uses this account. Members keep their connected accounts and source permissions.'
            : CONNECTOR_SWITCH_NOTICE[form.accessMode])}
      </p>
    </div>
  ) : undefined

  return (
    <div className={styles.panel}>
      {form.showGitLabPermissions && (
        <>
          <GitLabTokenChoice form={form.gitlabPermissions} disabled={busy || !form.canAdmin} />
          <SecretField
            label='Personal access token'
            placeholder='Leave blank to keep the saved token'
            value={form.gitlabPermissions.apiKey}
            onChange={form.gitlabPermissions.setApiKey}
            autoComplete='new-password'
            optional
            disabled={busy || !form.canAdmin}
          />
        </>
      )}
      {form.availability.error && (
        <FailureNotice
          message='Could not load connection availability.'
          retrying={form.availability.isFetching}
          onRetry={form.availability.refetch}
        />
      )}
      {form.isGitHubInstallationSource ? (
        <GitHubConnectionField
          installations={form.installations}
          credentialId={form.contentCredentialId}
          isLoading={form.credentialsQuery.isLoading}
          isFetching={form.credentialsQuery.isFetching}
          error={form.credentialsQuery.error}
          disabled={busy || !form.canAdmin}
          onRetry={() => void form.credentialsQuery.refetch()}
          onConnect={() =>
            void form.githubSetup.connect(form.installations.length ? 'install' : undefined)
          }
          connecting={form.githubSetup.pending}
          connectionError={form.githubSetup.error}
          hint={
            form.accessDirty
              ? 'Keeps the current repository. To add another repository, add a new source.'
              : undefined
          }
          onCancel={form.githubSetup.cancel}
          onCheckConnection={() => void form.githubSetup.checkConnection()}
          isChecking={form.githubSetup.isChecking}
          onChange={form.setContentCredentialId}
        >
          {form.accessDirty && (
            <span className={styles.buttons}>
              <Button
                variant='outline'
                onClick={() => void form.applyAccess()}
                disabled={
                  !form.accessComplete || !form.contentCredentialId || busy || !form.canAdmin
                }
              >
                {form.switchingAccess ? 'Updating…' : 'Change connection'}
              </Button>
              <Button onClick={form.resetAccess} disabled={busy}>
                Cancel
              </Button>
            </span>
          )}
        </GitHubConnectionField>
      ) : (
        <>
          {form.syncsPerMember && meta?.supportsSeparateContentCredential && (
            <ContentCredentialField
              credentialId={form.contentCredentialId}
              onChange={form.setContentCredentialId}
              options={accounts}
              disabled={busy || !form.canAdmin || form.credentialsQuery.isLoading}
            />
          )}
          {meta && form.showAccessField && !form.hideFixedAccessMode && (
            <ConnectorAccessField
              scope={form.scope}
              connectorConfig={meta}
              accessMode={form.accessMode}
              onChange={form.setAccessMode}
              canAdmin={form.canAdmin}
              locked={form.isSearchIndex}
              availabilityReady={form.availability.isReady}
              allowMembers={form.allowMembers}
              allowAdmin={form.allowAdmin}
              allowWorkspace={!form.isSearchIndex}
              disabled={busy}
              footer={accessFooter}
            />
          )}
        </>
      )}
      {meta && form.needsWorkspaceCredential && form.canAdmin && (
        <SelectField
          label={
            form.isSearchIndex
              ? form.requiresServiceAccount
                ? 'Service account'
                : 'Account'
              : 'Indexing account'
          }
          value={form.workspaceCredentialId ?? form.storedCredentialId ?? null}
          placeholder='Select the account to sync as'
          onValueChange={(value) => {
            if (value === ADD_SERVICE_ACCOUNT) form.setAddingServiceAccount(true)
            else form.setWorkspaceCredentialId(value)
          }}
          options={[
            ...accounts,
            ...credentialActionOptions(
              form.serviceAccount
                ? [
                    {
                      value: ADD_SERVICE_ACCOUNT,
                      label: form.serviceAccount.label,
                      onSelect: () => form.setAddingServiceAccount(true),
                    },
                  ]
                : [],
              accounts.length
            ),
          ]}
          disabled={busy || form.credentialsQuery.isLoading || noAccounts}
          disabledReason={
            noAccounts ? `Connect a ${meta.name} account on the Connect page first` : undefined
          }
        />
      )}
      {meta &&
        !form.isGitHubInstallationSource &&
        form.syncsPerMember &&
        meta.configFields.some(
          (field) => field.type === 'selector' && form.config.isFieldVisible(field)
        ) && (
          <SelectField
            label='Account for browsing'
            value={form.browseCredentialId ?? null}
            placeholder={`Select your ${meta.name} account`}
            onValueChange={form.setBrowseCredentialId}
            options={form.rawCredentials.map((credential) => ({
              value: credential.id,
              label: credential.name || credential.provider,
              leading: mark,
            }))}
            disabled={busy || form.credentialsQuery.isLoading}
          />
        )}
      {fields((field) => !form.isOptionalSetupField(field))}
      {form.showGitLabPermissions && (
        <>
          <GitLabPermissionUploads
            form={form.gitlabPermissions}
            disabled={busy || !form.canAdmin}
          />
          <GitLabDiscoveryProgress wait={form.gitlabPermissions.discovery} />
          {fields(form.isOptionalSetupField)}
        </>
      )}
      {syncFrequency}
      {form.saveBlockedReason && <InlineNotice intent='warning' message={form.saveBlockedReason} />}
      {form.error && <FailureNotice message={form.error} />}
      {form.addingServiceAccount && form.serviceAccount && (
        <ServiceAccountModal
          open
          onOpenChange={form.setAddingServiceAccount}
          scope={form.scope}
          serviceAccountProviderId={form.serviceAccount.serviceAccountProviderId}
          serviceName={form.serviceAccount.serviceName}
          atlassianProduct={form.serviceAccount.atlassianProduct}
          atlassianSetupGuideUrl={form.serviceAccount.atlassianSetupGuideUrl}
          onCreated={(credentialId) => {
            form.setWorkspaceCredentialId(credentialId)
            form.setAddingServiceAccount(false)
          }}
        />
      )}
    </div>
  )
}
