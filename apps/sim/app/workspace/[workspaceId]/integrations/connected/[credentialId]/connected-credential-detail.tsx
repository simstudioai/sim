'use client'

import { type ComponentType, useCallback, useMemo, useRef, useState } from 'react'
import {
  Badge,
  ChipCopyInput,
  ChipInput,
  ChipModalField,
  ChipTextarea,
  cn,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeClass,
  useScrollEdges,
} from '@sim/emcn'
import { RefreshCw, Unlink } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { formatDateTime } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { DetailsPage } from '@/components/details-header/details-header'
import { EmptyState } from '@/components/empty-state/empty-state'
import { QueryLoadError } from '@/components/resource-states'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { SettingsField } from '@/components/settings/settings-field'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsSection } from '@/components/settings/settings-section'
import { LoadingStatus } from '@/components/ui/loading-status'
import { toastError } from '@/lib/api/client/error-toast'
import { readableData } from '@/lib/api/client/errors'
import type { CredentialWorkflowUsage } from '@/lib/api/contracts/credentials'
import { writeOAuthReturnContext } from '@/lib/credentials/client-state'
import { resolveCredentialDisplay } from '@/lib/integrations/credential-display'
import { ConnectOAuthModal } from '@/app/workspace/[workspaceId]/components/connect-oauth-modal'
import {
  AddPeopleModal,
  CredentialMembersSection,
  useCredentialDetailForm,
} from '@/app/workspace/[workspaceId]/components/credential-detail'
import { shareAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { ConnectPersonalTokenModal } from '@/app/workspace/[workspaceId]/integrations/components/connect-personal-token-modal'
import {
  ConnectServiceAccountModal,
  type ServiceAccountProviderId,
} from '@/app/workspace/[workspaceId]/integrations/components/connect-service-account-modal'
import { DisconnectConfirmModal } from '@/app/workspace/[workspaceId]/integrations/components/disconnect-confirm-modal'
import { useSavedTokenExpiryLabel } from '@/app/workspace/[workspaceId]/integrations/hooks/use-saved-token-expiry-label'
import { BrandIcon } from '@/blocks/brand-icon'
import {
  useCreateCredentialDraft,
  useCredentialWorkflowUsage,
  useDeleteWorkspaceCredential,
  useWorkspaceCredentials,
  type WorkspaceCredential,
} from '@/hooks/queries/credentials'
import { useConnectOAuthService, useOAuthConnections } from '@/hooks/queries/oauth/connections'
import { useOAuthCredentialDetail } from '@/hooks/queries/oauth/credentials'
import {
  assertMicrosoftDataverseReconnectAvailable,
  useConnectMicrosoftDataverseOAuthService,
  useMicrosoftDataverseCredentialBinding,
} from '@/hooks/queries/oauth/microsoft-dataverse-connections'
import { useOAuthReturnRouter } from '@/hooks/use-oauth-return'

const logger = createLogger('ConnectedCredentialDetail')

/**
 * The consequence sentence for a disconnect that breaks deployed workflows. Says "until" rather
 * than "permanently": choosing another account and redeploying restores each one.
 */
function describeWorkflowUsage(total: number): string {
  return total === 1
    ? '1 deployed workflow in this workspace uses this account and will stop working until it is given another account and redeployed.'
    : `${total} deployed workflows in this workspace use this account and will stop working until each is given another account and redeployed.`
}

interface WorkflowUsageListProps {
  usage: CredentialWorkflowUsage
}

/** The workflows a disconnect would break, scheduled ones tagged, with a count of any not listed. */
function WorkflowUsageList({ usage }: WorkflowUsageListProps) {
  const { workflows, total } = usage
  const scrollRef = useRef<HTMLUListElement>(null)
  const scrollEdges = useScrollEdges(scrollRef)
  return (
    <ul
      ref={scrollRef}
      {...scrollFadeAttributes(scrollEdges)}
      className={cn('flex max-h-50 flex-col gap-1 overflow-y-auto', scrollFadeClass)}
    >
      {workflows.map((workflow) => (
        <li key={workflow.workflowId} className='flex min-w-0 items-center gap-2'>
          <OverflowText
            label={workflow.workflowName}
            className='text-sm text-[var(--text-primary)]'
          />
          {workflow.hasActiveSchedule && <Badge>Scheduled</Badge>}
        </li>
      ))}
      {total > workflows.length && (
        <li className='text-sm text-[var(--text-muted)]'>and {total - workflows.length} more</li>
      )}
    </ul>
  )
}

interface ConnectedCredentialDetailProps {
  workspaceId: string
  credentialId: string
}

export function ConnectedCredentialDetail({
  workspaceId,
  credentialId,
}: ConnectedCredentialDetailProps) {
  const router = useRouter()
  const integrationsHref = `/workspace/${workspaceId}/integrations`

  useOAuthReturnRouter()

  const credentialsQuery = useWorkspaceCredentials({
    workspaceId,
    enabled: Boolean(workspaceId),
  })
  const credentialsLoading = credentialsQuery.isPending
  const credentials = readableData(credentialsQuery) ?? []

  const { data: oauthConnections = [] } = useOAuthConnections()
  const connectOAuthService = useConnectOAuthService()
  const createDraft = useCreateCredentialDraft()
  const deleteCredential = useDeleteWorkspaceCredential(workspaceId)

  const credential = useMemo<WorkspaceCredential | null>(
    () => credentials.find((c) => c.id === credentialId) ?? null,
    [credentials, credentialId]
  )
  const isDataverseCredential =
    credential?.type === 'oauth' && credential.providerId === 'microsoft-dataverse'
  const dataverseCredentialQuery = useOAuthCredentialDetail(
    isDataverseCredential ? credentialId : undefined,
    undefined,
    isDataverseCredential
  )
  const dataverseBinding = useMicrosoftDataverseCredentialBinding({
    isPending: dataverseCredentialQuery.isPending,
    providerId: credential?.type === 'oauth' ? (credential.providerId ?? undefined) : undefined,
    scopes: dataverseCredentialQuery.data?.[0]?.scopes,
  })
  const connectMicrosoftDataverseOAuthService = useConnectMicrosoftDataverseOAuthService()
  const isAdmin = credential?.role === 'admin'
  const expiryLabel = useSavedTokenExpiryLabel(credential?.expiresAt)

  const [showDeleteConfirmDialog, setShowDeleteConfirmDialog] = useState(false)
  // Secrets are referenced by name, not credential id, so the usage read refuses them.
  const isSecret = credential?.type === 'env_workspace' || credential?.type === 'env_personal'
  const workflowUsage = useCredentialWorkflowUsage(
    { credentialId, workspaceId },
    showDeleteConfirmDialog && !isSecret
  )
  /**
   * Every open refetches, and only a settled, successful check is shown: a cached list from an
   * earlier open may be stale. `isFetching`, not `isPending`, so a query that cannot run never
   * holds Disconnect.
   */
  const checkingUsage = showDeleteConfirmDialog && workflowUsage.isFetching
  const usageSettled = showDeleteConfirmDialog && !workflowUsage.isFetching
  const usageCheckFailed = usageSettled && workflowUsage.isError
  const usage =
    usageSettled && !workflowUsage.isError && workflowUsage.data?.total ? workflowUsage.data : null
  const [isShareModalOpen, setIsShareModalOpen] = useState(false)
  const [reconnectOpen, setReconnectOpen] = useState(false)

  const display = useMemo(
    () => (credential ? resolveCredentialDisplay(credential) : null),
    [credential]
  )
  const serviceConfig = display?.service ?? null
  /** Back returns to the credential's integration, where it is listed, when the catalog has one. */
  const backHref = display?.integration
    ? `${integrationsHref}/${display.integration.slug}`
    : integrationsHref

  const form = useCredentialDetailForm({
    credential,
    isAdmin,
    backHref,
    workspaceId,
  })

  const oauthServiceNameByProviderId = useMemo(
    () => new Map(oauthConnections.map((service) => [service.providerId, service.name])),
    [oauthConnections]
  )
  const resolveProviderLabel = useCallback(
    (providerId?: string | null): string => {
      if (!providerId) return ''
      return oauthServiceNameByProviderId.get(providerId) || providerId
    },
    [oauthServiceNameByProviderId]
  )

  const handleReconnectOAuth = async () => {
    if (!credential || credential.type !== 'oauth' || !credential.providerId || !workspaceId) return
    try {
      if (isDataverseCredential) {
        assertMicrosoftDataverseReconnectAvailable({
          bindingState: dataverseBinding.state,
          credentialQueryFailed: dataverseCredentialQuery.isError,
        })
      }

      const draft = await createDraft.mutateAsync({
        workspaceId,
        providerId: credential.providerId,
        displayName: credential.displayName,
        description: credential.description || undefined,
        credentialId: credential.id,
      })

      const oauthPreCount = credentials.filter(
        (c) => c.type === 'oauth' && c.providerId === credential.providerId
      ).length
      writeOAuthReturnContext({
        origin: 'integrations',
        displayName: credential.displayName,
        providerId: credential.providerId,
        preCount: oauthPreCount,
        workspaceId,
        reconnect: true,
        requestedAt: Date.now(),
      })

      if (dataverseBinding.state === 'bound' && dataverseBinding.environmentUrl) {
        await connectMicrosoftDataverseOAuthService.mutateAsync({
          callbackURL: window.location.href,
          draftId: draft.draftId,
          environmentUrl: dataverseBinding.environmentUrl,
        })
      } else {
        await connectOAuthService.mutateAsync({
          providerId: credential.providerId,
          callbackURL: window.location.href,
          draftId: draft.draftId,
        })
      }
    } catch (error: unknown) {
      toastError("Couldn't reconnect account", error)
      logger.error('Failed to reconnect OAuth credential', error)
    }
  }

  /**
   * Every credential type disconnects through the workspace-scoped credential
   * delete, which authorizes against credential admin — explicit members and
   * derived workspace admins alike.
   */
  const handleConfirmDelete = async () => {
    if (!credential) return
    await deleteCredential.mutateAsync(credential.id)
    router.push(backHref)
  }

  const reconnectable =
    credential?.type === 'oauth' ||
    credential?.type === 'service_account' ||
    credential?.type === 'personal_token'
  const actions: SettingsAction[] | undefined =
    credential && isAdmin
      ? [
          ...(reconnectable
            ? [
                {
                  id: 'reconnect',
                  label: 'Reconnect',
                  icon: RefreshCw,
                  onSelect:
                    credential.type === 'oauth' && credential.providerId !== 'quickbooks'
                      ? () => void handleReconnectOAuth()
                      : () => setReconnectOpen(true),
                  disabled:
                    connectOAuthService.isPending ||
                    connectMicrosoftDataverseOAuthService.isPending ||
                    dataverseBinding.isPending,
                },
              ]
            : []),
          ...(credential.type !== 'personal_token'
            ? [shareAction(() => setIsShareModalOpen(true))]
            : []),
          {
            id: 'delete',
            label: 'Disconnect',
            icon: Unlink,
            destructive: true,
            onSelect: () => setShowDeleteConfirmDialog(true),
            disabled: deleteCredential.isPending,
          },
          ...saveDiscardActions({
            dirty: form.isDirty,
            saving: form.isSaving,
            onSave: form.save,
            onDiscard: form.discard,
          }),
        ]
      : undefined
  const header = { backHref, onBack: form.handleBackClick }

  if (credentialsLoading && !credential) {
    return (
      <DetailsPage {...header}>
        <LoadingStatus>Loading account…</LoadingStatus>
      </DetailsPage>
    )
  }

  const loadError = credentialsQuery.error && (
    <QueryLoadError query={credentialsQuery} fallback="Couldn't load account" />
  )

  if (!credential && loadError) {
    return <DetailsPage {...header}>{loadError}</DetailsPage>
  }

  if (!credential) {
    return (
      <DetailsPage {...header}>
        <EmptyState inset='none' title='Account not found' />
      </DetailsPage>
    )
  }

  const serviceName =
    display?.detailTitle || resolveProviderLabel(credential.providerId) || 'Unknown service'

  return (
    <>
      <DetailsPage
        {...header}
        subject={{
          title: credential.displayName,
          leading: display?.icon ? <BrandIcon icon={display.icon} /> : undefined,
          detail: credential.needsReconnect ? `${serviceName} · Reconnect needed` : serviceName,
          actions,
        }}
      >
        {loadError}

        {!credential.needsReconnect && credential.missingScopes?.length ? (
          <SettingsSection label='Permissions'>
            <span className='text-sm text-[var(--text-muted)]'>
              Some newer actions need permissions this connection doesn't have.{' '}
              {isAdmin ? 'Reconnect to grant them.' : 'Ask a credential admin to reconnect it.'}
            </span>
          </SettingsSection>
        ) : null}

        <SettingsSection label='Details'>
          <SettingsField label='Account ID' htmlFor='credential-id'>
            <ChipCopyInput id='credential-id' value={credential.id} copyLabel='Copy account ID' />
          </SettingsField>
          <SettingsField label='Display name' htmlFor='credential-display-name'>
            <ChipInput
              id='credential-display-name'
              value={form.displayNameDraft}
              onChange={(event) => form.setDisplayNameDraft(event.target.value)}
              autoComplete='off'
              data-lpignore='true'
              readOnly={!isAdmin}
            />
          </SettingsField>
          <SettingsField label='Description' htmlFor='credential-description'>
            <ChipTextarea
              id='credential-description'
              rows={4}
              value={form.descriptionDraft}
              onChange={(event) => form.setDescriptionDraft(event.target.value)}
              maxLength={500}
              autoComplete='off'
              data-lpignore='true'
              viewOnly={!isAdmin}
            />
          </SettingsField>
          {credential.type === 'personal_token' && credential.instanceUrl && (
            <SettingsField label='GitLab instance'>
              <ChipCopyInput value={credential.instanceUrl} copyLabel='Copy GitLab instance' />
            </SettingsField>
          )}
          {credential.expiresAt && (
            <SettingsField label='Token expiry'>
              {`${formatDateTime(new Date(credential.expiresAt), 'UTC')} · ${expiryLabel}`}
            </SettingsField>
          )}
        </SettingsSection>

        {credential.type !== 'personal_token' && (
          <CredentialMembersSection
            credentialId={credential.id}
            credentialName={credential.displayName}
            isAdmin={isAdmin}
            leaveHref={backHref}
          />
        )}
      </DetailsPage>

      <DisconnectConfirmModal
        open={showDeleteConfirmDialog}
        onOpenChange={setShowDeleteConfirmDialog}
        name={credential.displayName}
        text={[
          usage && { text: `${describeWorkflowUsage(usage.total)} ` },
          'This cannot be undone',
        ]}
        onConfirm={handleConfirmDelete}
        disabled={checkingUsage}
        disabledReason='Checking which deployed workflows use this account'
      >
        {checkingUsage && (
          <p className='px-2 text-sm text-[var(--text-muted)]'>Checking deployed workflows…</p>
        )}
        {usageCheckFailed && (
          <p className='px-2 text-sm text-[var(--text-muted)]'>
            Couldn't check which deployed workflows use this account.
          </p>
        )}
        {usage && (
          <ChipModalField type='custom' title='Deployed workflows'>
            <WorkflowUsageList usage={usage} />
          </ChipModalField>
        )}
      </DisconnectConfirmModal>

      {credential.type !== 'personal_token' && (
        <AddPeopleModal
          credentialId={credential.id}
          kind='integration'
          name={credential.displayName}
          open={isShareModalOpen}
          onOpenChange={setIsShareModalOpen}
        />
      )}

      {credential.type === 'personal_token' && (
        <ConnectPersonalTokenModal
          open={reconnectOpen}
          onOpenChange={setReconnectOpen}
          workspaceId={workspaceId}
          credentialId={credential.id}
          instanceUrl={credential.instanceUrl}
        />
      )}
      {credential.type === 'service_account' && credential.providerId && (
        <ConnectServiceAccountModal
          open={reconnectOpen}
          onOpenChange={setReconnectOpen}
          workspaceId={workspaceId}
          serviceAccountProviderId={credential.providerId as ServiceAccountProviderId}
          serviceName={display?.familyName || serviceConfig?.name || credential.displayName}
          serviceIcon={display?.icon as ComponentType<{ className?: string }>}
          credentialId={credential.id}
          credentialDisplayName={credential.displayName}
          credentialDescription={credential.description ?? undefined}
        />
      )}

      {credential.type === 'oauth' && credential.providerId === 'quickbooks' && (
        <ConnectOAuthModal
          open={reconnectOpen}
          onOpenChange={setReconnectOpen}
          mode='reauthorize'
          providerId={credential.providerId}
          serviceName={display?.familyName || serviceConfig?.name || credential.displayName}
          serviceIcon={display?.icon as ComponentType<{ className?: string }>}
          requiredScopes={serviceConfig?.scopes ?? []}
          reconnectTarget={{
            workspaceId,
            credentialId: credential.id,
            displayName: credential.displayName,
          }}
        />
      )}
    </>
  )
}
