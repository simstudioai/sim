'use client'

import { type ComponentType, useCallback, useMemo, useRef, useState } from 'react'
import {
  Chip,
  ChipConfirmModal,
  ChipCopyInput,
  ChipInput,
  ChipLink,
  ChipModalField,
  ChipTag,
  ChipTextarea,
  cn,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeClass,
  Send,
  toast,
  useScrollEdges,
} from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { formatDateTime } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { SaveDiscardChips } from '@/components/settings/save-discard-actions'
import type { CredentialWorkflowUsage } from '@/lib/api/contracts/credentials'
import { clearOAuthReturnContext, writeOAuthReturnContext } from '@/lib/credentials/client-state'
import { resolveCredentialDisplay } from '@/lib/integrations/credential-display'
import { ConnectOAuthModal } from '@/app/workspace/[workspaceId]/components/connect-oauth-modal'
import {
  AddPeopleModal,
  CredentialDetailHeading,
  CredentialDetailLayout,
  CredentialMembersSection,
  DetailSection,
  useCredentialDetailForm,
} from '@/app/workspace/[workspaceId]/components/credential-detail'
import {
  RESOURCE_TILE_BASE,
  RESOURCE_TILE_PLAIN,
} from '@/app/workspace/[workspaceId]/components/resource-tile'
import { ConnectPersonalTokenModal } from '@/app/workspace/[workspaceId]/integrations/components/connect-personal-token-modal'
import {
  ConnectServiceAccountModal,
  type ServiceAccountProviderId,
} from '@/app/workspace/[workspaceId]/integrations/components/connect-service-account-modal'
import { IntegrationTile } from '@/app/workspace/[workspaceId]/integrations/components/integrations-showcase'
import { useSavedTokenExpiryLabel } from '@/app/workspace/[workspaceId]/integrations/hooks/use-saved-token-expiry-label'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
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
      className={cn('flex max-h-[200px] flex-col gap-1 overflow-y-auto', scrollFadeClass)}
    >
      {workflows.map((workflow) => (
        <li key={workflow.workflowId} className='flex min-w-0 items-center gap-2'>
          <OverflowText
            label={workflow.workflowName}
            className='text-small text-[var(--text-body)]'
          />
          {workflow.hasActiveSchedule && <ChipTag variant='gray'>Scheduled</ChipTag>}
        </li>
      ))}
      {total > workflows.length && (
        <li className='text-small text-[var(--text-muted)]'>and {total - workflows.length} more</li>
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

  const { data: credentials = [], isPending: credentialsLoading } = useWorkspaceCredentials({
    workspaceId,
    enabled: Boolean(workspaceId),
  })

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

  const form = useCredentialDetailForm({
    credential,
    isAdmin,
    backHref: integrationsHref,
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

  const display = useMemo(
    () => (credential ? resolveCredentialDisplay(credential) : null),
    [credential]
  )
  const serviceConfig = display?.service ?? null
  const integrationBlockType = display?.blockType ?? ''

  const handleReconnectOAuth = async () => {
    if (!credential || credential.type !== 'oauth' || !credential.providerId || !workspaceId) return
    let returnContextWritten = false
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
      returnContextWritten = true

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
      if (returnContextWritten) clearOAuthReturnContext()
      toast.error('Failed to reconnect', {
        description: getErrorMessage(error, 'Try again in a moment.'),
      })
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
    try {
      await deleteCredential.mutateAsync(credential.id)
      setShowDeleteConfirmDialog(false)
      router.push(integrationsHref)
    } catch (error) {
      toast.error('Failed to disconnect', {
        description: getErrorMessage(error, 'Try again in a moment.'),
      })
      logger.error('Failed to disconnect integration', error)
    }
  }

  const back = (
    <ChipLink href={integrationsHref} onClick={form.handleBackClick} leftIcon={ArrowLeft}>
      Integrations
    </ChipLink>
  )

  const actions =
    credential && isAdmin ? (
      <>
        {(credential.type === 'oauth' ||
          credential.type === 'service_account' ||
          credential.type === 'personal_token') && (
          <Chip
            onClick={
              credential.type === 'service_account' || credential.type === 'personal_token'
                ? () => setReconnectOpen(true)
                : credential.providerId === 'quickbooks'
                  ? () => setReconnectOpen(true)
                  : handleReconnectOAuth
            }
            disabled={
              connectOAuthService.isPending ||
              connectMicrosoftDataverseOAuthService.isPending ||
              dataverseBinding.isPending
            }
            leftIcon={display?.icon ?? undefined}
          >
            Reconnect
          </Chip>
        )}
        {credential.type !== 'personal_token' && (
          <Chip leftIcon={Send} onClick={() => setIsShareModalOpen(true)}>
            Share
          </Chip>
        )}
        <Chip
          onClick={() => setShowDeleteConfirmDialog(true)}
          disabled={deleteCredential.isPending}
        >
          Disconnect
        </Chip>
        <SaveDiscardChips
          dirty={form.isDirty}
          saving={form.isSaving}
          onSave={form.save}
          onDiscard={form.discard}
        />
      </>
    ) : null

  if (credentialsLoading && !credential) {
    return (
      <CredentialDetailLayout back={back} actions={actions}>
        <SettingsEmptyState variant='inline'>Loading...</SettingsEmptyState>
      </CredentialDetailLayout>
    )
  }

  if (!credential) {
    return (
      <CredentialDetailLayout back={back} actions={actions}>
        <SettingsEmptyState variant='inline'>Credential not found</SettingsEmptyState>
      </CredentialDetailLayout>
    )
  }

  const headingTitle =
    display?.detailTitle || resolveProviderLabel(credential.providerId) || 'Unknown service'

  return (
    <>
      <CredentialDetailLayout back={back} actions={actions}>
        <CredentialDetailHeading
          leading={
            display?.icon ? (
              <IntegrationTile blockType={integrationBlockType} icon={display.icon} />
            ) : (
              <div className={cn(RESOURCE_TILE_BASE, RESOURCE_TILE_PLAIN)}>
                <span className='text-small text-[var(--text-tertiary)]'>
                  {resolveProviderLabel(credential.providerId).slice(0, 1) || '?'}
                </span>
              </div>
            )
          }
          title={headingTitle}
          subtitle={display?.detailSubtitle ?? 'Connected service'}
        />

        {credential.needsReconnect && (
          <DetailSection title='Status'>
            <span className='text-small text-[var(--text-secondary)]'>
              This connection stopped working. Agents and workflows that use it will fail until it
              is reconnected.
            </span>
          </DetailSection>
        )}

        {!credential.needsReconnect && credential.missingScopes?.length ? (
          <DetailSection title='Permissions'>
            <span className='text-small text-[var(--text-secondary)]'>
              Some newer actions need permissions this connection doesn't have.{' '}
              {isAdmin ? 'Reconnect to grant them.' : 'Ask a credential admin to reconnect it.'}
            </span>
          </DetailSection>
        ) : null}

        <DetailSection title='Credential ID'>
          <ChipCopyInput id='credential-id' value={credential.id} copyLabel='Copy credential ID' />
        </DetailSection>

        <DetailSection title='Display name'>
          <ChipInput
            id='credential-display-name'
            value={form.displayNameDraft}
            onChange={(event) => form.setDisplayNameDraft(event.target.value)}
            autoComplete='off'
            data-lpignore='true'
            disabled={!isAdmin}
          />
        </DetailSection>

        <DetailSection title='Description'>
          <ChipTextarea
            id='credential-description'
            rows={4}
            value={form.descriptionDraft}
            onChange={(event) => form.setDescriptionDraft(event.target.value)}
            placeholder='Add a description...'
            maxLength={500}
            autoComplete='off'
            data-lpignore='true'
            disabled={!isAdmin}
          />
        </DetailSection>

        {credential.type !== 'personal_token' && (
          <CredentialMembersSection
            credentialId={credential.id}
            credentialName={credential.displayName}
            isAdmin={isAdmin}
            leaveHref={integrationsHref}
          />
        )}
        {credential.type === 'personal_token' && credential.instanceUrl && (
          <DetailSection title='GitLab instance'>
            <ChipCopyInput value={credential.instanceUrl} copyLabel='Copy GitLab instance' />
          </DetailSection>
        )}
        {credential.expiresAt && (
          <DetailSection title='Token expiry'>
            <span className='text-small text-[var(--text-secondary)]'>
              {formatDateTime(new Date(credential.expiresAt), 'UTC')} · {expiryLabel}
            </span>
          </DetailSection>
        )}
      </CredentialDetailLayout>

      <ChipConfirmModal
        open={showDeleteConfirmDialog}
        onOpenChange={setShowDeleteConfirmDialog}
        srTitle='Disconnect integration'
        title='Disconnect integration'
        text={[
          'Disconnect ',
          { text: credential.displayName, bold: true },
          '?',
          usage && { text: ` ${describeWorkflowUsage(usage.total)}`, error: true },
          ' This cannot be undone.',
        ]}
        confirm={{
          label: 'Disconnect',
          onClick: handleConfirmDelete,
          pending: deleteCredential.isPending,
          pendingLabel: 'Disconnecting...',
          disabled: checkingUsage,
          disabledTooltip: 'Checking which deployed workflows use this account',
        }}
      >
        {checkingUsage && (
          <p className='px-2 text-small text-[var(--text-muted)]'>Checking deployed workflows...</p>
        )}
        {usageCheckFailed && (
          <p className='px-2 text-small text-[var(--text-muted)]'>
            Couldn't check which deployed workflows use this account.
          </p>
        )}
        {usage && (
          <ChipModalField type='custom' title='Deployed workflows'>
            <WorkflowUsageList usage={usage} />
          </ChipModalField>
        )}
      </ChipConfirmModal>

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
          toolName='QuickBooks'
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
