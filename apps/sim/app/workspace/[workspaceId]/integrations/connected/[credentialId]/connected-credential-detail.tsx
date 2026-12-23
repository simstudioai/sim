'use client'

import { type ComponentType, useCallback, useMemo, useRef, useState } from 'react'
import {
  Badge,
  Chip,
  ChipConfirmModal,
  ChipCopyInput,
  ChipInput,
  ChipLink,
  ChipModalField,
  ChipTextarea,
  cn,
  EmptyLine,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeClass,
  toast,
  useScrollEdges,
} from '@sim/emcn'
import { ArrowLeft, Share } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { formatDateTime } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { ResourceLoadError } from '@/components/resource-states'
import { SaveDiscardChips } from '@/components/settings/save-discard-actions'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { CredentialWorkflowUsage } from '@/lib/api/contracts/credentials'
import { writeOAuthReturnContext } from '@/lib/credentials/client-state'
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
      className={cn('flex max-h-[200px] flex-col gap-1 overflow-y-auto', scrollFadeClass)}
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
  const {
    isPending: credentialsLoading,
    error: credentialsError,
    isFetching: isCredentialsFetching,
    refetch: refetchCredentials,
  } = credentialsQuery
  const credentials =
    (isBlockingQueryError(credentialsQuery) ? undefined : credentialsQuery.data) ?? []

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
      toast.error("Couldn't reconnect account", {
        description: getUserFacingErrorMessage(error, ''),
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
    await deleteCredential.mutateAsync(credential.id)
    router.push(integrationsHref)
  }

  const back = (
    <ChipLink href={integrationsHref} onClick={form.handleBackClick} leftIcon={ArrowLeft}>
      Back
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
          <Chip leftIcon={Share} onClick={() => setIsShareModalOpen(true)}>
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
    return <CredentialDetailLayout back={back} actions={actions} />
  }

  const loadError = credentialsError && (
    <ResourceLoadError
      message={getUserFacingErrorMessage(credentialsError, "Couldn't load credential")}
      isRetrying={isCredentialsFetching}
      onRetry={() => void refetchCredentials()}
    />
  )

  if (!credential && loadError) {
    return <CredentialDetailLayout back={back}>{loadError}</CredentialDetailLayout>
  }

  if (!credential) {
    return (
      <CredentialDetailLayout back={back} actions={actions}>
        <EmptyLine>Credential not found</EmptyLine>
      </CredentialDetailLayout>
    )
  }

  const headingTitle =
    display?.detailTitle || resolveProviderLabel(credential.providerId) || 'Unknown service'

  return (
    <>
      <CredentialDetailLayout back={back} actions={actions}>
        {loadError}
        <CredentialDetailHeading
          leading={
            display?.icon ? (
              <BrandIcon icon={display.icon} className='size-8 shrink-0' />
            ) : (
              <div className={cn(RESOURCE_TILE_BASE, RESOURCE_TILE_PLAIN)}>
                <span className='text-sm text-[var(--text-muted)]'>
                  {resolveProviderLabel(credential.providerId).slice(0, 1) || '?'}
                </span>
              </div>
            )
          }
          title={headingTitle}
          subtitle={display?.detailSubtitle}
        />

        {credential.needsReconnect && (
          <DetailSection title='Status'>
            <span className='text-sm text-[var(--text-muted)]'>
              This connection stopped working. Agents and workflows that use it will fail until it
              is reconnected.
            </span>
          </DetailSection>
        )}

        {!credential.needsReconnect && credential.missingScopes?.length ? (
          <DetailSection title='Permissions'>
            <span className='text-sm text-[var(--text-muted)]'>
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
            <span className='text-sm text-[var(--text-muted)]'>
              {formatDateTime(new Date(credential.expiresAt), 'UTC')} · {expiryLabel}
            </span>
          </DetailSection>
        )}
      </CredentialDetailLayout>

      <ChipConfirmModal
        open={showDeleteConfirmDialog}
        onOpenChange={setShowDeleteConfirmDialog}
        title='Disconnect integration'
        text={[
          usage && { text: `${describeWorkflowUsage(usage.total)} ` },
          'This cannot be undone',
        ]}
        confirm={{
          label: 'Disconnect',
          onClick: handleConfirmDelete,
          pendingLabel: 'Disconnecting…',
          disabled: checkingUsage,
          disabledReason: 'Checking which deployed workflows use this account',
        }}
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
