'use client'

import { useEffect, useState } from 'react'
import { ActivityRow } from '@sim/emcn'
import { RefreshCw, Settings } from '@sim/emcn/icons'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import type { ConnectorData } from '@/lib/api/contracts/knowledge/connectors'
import { type ResourceScope, resourceScopeFields } from '@/lib/core/resource-scope'
import {
  CREDENTIAL_REMOVED_SYNC_ERROR,
  CREDENTIAL_REVOKED_SYNC_ERROR,
} from '@/lib/knowledge/connectors/sync-limits'
import { getCanonicalScopesForProvider, getProviderIdFromServiceId } from '@/lib/oauth'
import { getMissingRequiredScopes } from '@/lib/oauth/utils'
import { ConnectOAuthModal } from '@/app/workspace/[workspaceId]/components/connect-oauth-modal'
import { getConnectorRequiredScopes, isConnectorCredentialTypeAllowed } from '@/connectors/auth'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'
import { useOAuthCredentials } from '@/hooks/queries/oauth/credentials'
import { useCredentialRefreshTriggers } from '@/hooks/use-credential-refresh-triggers'
import { usePermissionConfig } from '@/hooks/use-permission-config'

interface ConnectorRecoveryProps {
  connector: ConnectorData
  scope: ResourceScope
  knowledgeBaseId: string
  isSearchIndex?: boolean
  canEdit: boolean
  onEdit?: () => void
}

export function ConnectorRecovery({
  connector,
  scope,
  knowledgeBaseId,
  isSearchIndex = false,
  canEdit,
  onEdit,
}: ConnectorRecoveryProps) {
  const { isCapabilityAllowed } = usePermissionConfig()
  // Without a credential to reauthorize, reconnecting connects a new personal account.
  const canReconnect =
    Boolean(connector.credentialId) || isCapabilityAllowed('credentials.personal')
  const [showOAuthModal, setShowOAuthModal] = useState(false)
  const connectorDef = CONNECTOR_META_REGISTRY[connector.connectorType]
  const serviceId = connectorDef?.auth.mode === 'oauth' ? connectorDef.auth.provider : undefined
  const providerId = serviceId ? getProviderIdFromServiceId(serviceId) : undefined
  const requiredScopes = connectorDef
    ? getConnectorRequiredScopes(connectorDef.auth, connector.sourceConfig)
    : []
  const {
    data: credentials,
    isFetching: credentialsLoading,
    refetch: refetchCredentials,
  } = useOAuthCredentials(providerId, resourceScopeFields(scope))
  const selectedCredential = credentials?.find((item) => item.id === connector.credentialId)
  const requiresAccountSettings =
    (connectorDef &&
      !isConnectorCredentialTypeAllowed(connectorDef.auth, connector.accessMode, 'oauth')) ||
    selectedCredential?.type === 'service_account' ||
    Boolean(connector.credentialId && !selectedCredential && !credentialsLoading)
  const missingScopes = selectedCredential
    ? getMissingRequiredScopes(selectedCredential, requiredScopes)
    : []

  useCredentialRefreshTriggers(
    refetchCredentials,
    selectedCredential?.provider ?? providerId ?? '',
    scope
  )

  useEffect(() => {
    if (showOAuthModal && requiresAccountSettings) {
      setShowOAuthModal(false)
    }
  }, [showOAuthModal, requiresAccountSettings])

  const name = connectorDef?.name || connector.connectorType
  /** The connector's account hasn't loaded, so there is nothing to reauthorize yet. */
  const accountLoading = Boolean(connector.credentialId && !selectedCredential)

  function openReconnect() {
    if (!canEdit || requiresAccountSettings || accountLoading) return
    setShowOAuthModal(true)
  }

  function onOAuthOpenChange(open: boolean) {
    if (!open) {
      setShowOAuthModal(false)
    }
  }

  const docsUrl = isSearchIndex ? connectorDef?.searchDocsUrl : undefined
  const credentialRemoved =
    connector.lastSyncError === CREDENTIAL_REMOVED_SYNC_ERROR && !connector.credentialId
  const credentialRevoked =
    connector.lastSyncError === CREDENTIAL_REVOKED_SYNC_ERROR && Boolean(connector.credentialId)
  const reconnectRequired = credentialRemoved || credentialRevoked
  const pausedTitle =
    reconnectRequired && canReconnect
      ? 'Reconnect to resume syncing'
      : credentialRemoved
        ? 'Sync paused because its account was removed'
        : 'Sync paused after repeated failures'

  return (
    <>
      {connector.accessMode === 'members' && connector.memberSyncStatus === 'disabled' && (
        <ActivityRow
          readOnly
          flush
          title='Member sync is disabled'
          detail={
            connector.lastMemberSyncError ??
            'Members cannot search this source until its access settings are fixed'
          }
        />
      )}
      {connector.status === 'disabled' || reconnectRequired ? (
        <ActivityRow
          readOnly
          flush
          title={
            !canEdit
              ? pausedTitle
              : requiresAccountSettings
                ? 'Update the source account, then resume syncing'
                : serviceId && canReconnect
                  ? 'Reconnect to resume syncing'
                  : pausedTitle
          }
          actions={
            canEdit && requiresAccountSettings && onEdit ? (
              <SettingsRowActions
                subject={name}
                actions={[{ label: 'Settings', icon: Settings, primary: true, onSelect: onEdit }]}
              />
            ) : canEdit && canReconnect && !requiresAccountSettings && serviceId && providerId ? (
              <SettingsRowActions
                subject={name}
                actions={[
                  {
                    label: 'Reconnect',
                    icon: RefreshCw,
                    primary: true,
                    disabled: accountLoading,
                    disabledReason: accountLoading ? 'Loading the account' : undefined,
                    onSelect: openReconnect,
                  },
                ]}
              />
            ) : undefined
          }
        />
      ) : missingScopes.length > 0 ? (
        <ActivityRow
          readOnly
          flush
          title='Additional permissions required'
          actions={
            canEdit ? (
              <SettingsRowActions
                subject={name}
                actions={[
                  {
                    label: 'Update access',
                    icon: RefreshCw,
                    primary: true,
                    onSelect: openReconnect,
                  },
                ]}
              />
            ) : undefined
          }
        />
      ) : null}
      {showOAuthModal &&
        !requiresAccountSettings &&
        canEdit &&
        canReconnect &&
        serviceId &&
        providerId &&
        !connector.credentialId && (
          <ConnectOAuthModal
            mode='connect'
            origin='kb-connectors'
            open
            onOpenChange={onOAuthOpenChange}
            serviceId={serviceId}
            providerId={providerId}
            docsUrl={docsUrl}
            requiredScopes={getCanonicalScopesForProvider(providerId)}
            {...resourceScopeFields(scope)}
            knowledgeBaseId={knowledgeBaseId}
            connectorId={connector.id}
            connectorType={connector.connectorType}
          />
        )}
      {showOAuthModal &&
        !requiresAccountSettings &&
        canEdit &&
        serviceId &&
        providerId &&
        selectedCredential && (
          <ConnectOAuthModal
            mode='reauthorize'
            open
            onOpenChange={onOAuthOpenChange}
            requiredScopes={getCanonicalScopesForProvider(providerId)}
            newScopes={missingScopes}
            serviceId={serviceId}
            providerId={selectedCredential.provider}
            docsUrl={docsUrl}
            reconnectTarget={{
              ...resourceScopeFields(scope),
              credentialId: selectedCredential.id,
              displayName: selectedCredential.name,
            }}
            returnContext={{
              origin: 'kb-connectors',
              knowledgeBaseId,
              connectorId: connector.id,
              connectorType: connector.connectorType,
            }}
          />
        )}
    </>
  )
}
