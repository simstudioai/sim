'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { ActivityRow, Badge, Chip, ChipDropdown, ChipLink, cn } from '@sim/emcn'
import { ArrowLeft, Plus } from '@sim/emcn/icons'
import { stripVersionSuffix } from '@sim/utils/string'
import { useRouter } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { useWorkspaceAccessRequestFeatures } from '@/components/access-requests/permission-access-boundary'
import { RequestAccessAction } from '@/components/access-requests/request-access-action'
import { EmptyState } from '@/components/empty-state/empty-state'
import { HEADER_ACTION_CLUSTER, PAGE_HEADER_BAR } from '@/components/page-header-bar'
import { ResourceLoadError } from '@/components/resource-states'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import {
  blockTypeToIconMap,
  type Integration,
  resolveCredentialDisplay,
  resolveOAuthServiceForIntegration,
} from '@/lib/integrations'
import { isIntegrationPermitted } from '@/lib/integrations/access'
import { credentialProviderMatchesService } from '@/lib/oauth'
import { ConnectOAuthModal } from '@/app/workspace/[workspaceId]/components/connect-oauth-modal'
import { CredentialDetailHeading } from '@/app/workspace/[workspaceId]/components/credential-detail/components/credential-detail-heading'
import { RESOURCE_TILE_BASE } from '@/app/workspace/[workspaceId]/components/resource-tile'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { IntegrationBlockDetailFallback } from '@/app/workspace/[workspaceId]/integrations/[block]/integration-block-detail-fallback'
import { IntegrationSkillsSection } from '@/app/workspace/[workspaceId]/integrations/[block]/integration-skills-section'
import { connectParam } from '@/app/workspace/[workspaceId]/integrations/[block]/search-params'
import { ConnectPersonalTokenModal } from '@/app/workspace/[workspaceId]/integrations/components/connect-personal-token-modal'
import {
  ConnectServiceAccountModal,
  useServiceAccountConnectTarget,
} from '@/app/workspace/[workspaceId]/integrations/components/connect-service-account-modal'
import { IntegrationSection } from '@/app/workspace/[workspaceId]/integrations/components/integration-section'
import {
  CONNECT_MODE,
  resolveAvailableConnectMode,
} from '@/app/workspace/[workspaceId]/integrations/connect-route'
import { useScrollRestoration } from '@/app/workspace/[workspaceId]/integrations/hooks/use-scroll-restoration'
import { BrandIcon } from '@/blocks/brand-icon'
import { getTileIconColorClass } from '@/blocks/icon-color'
import { storeCuratedPrompt } from '@/blocks/integration-matcher'
import { getSuggestedSkillsForBlock } from '@/blocks/skills'
import { getTemplatesForBlock, type OwnedBlockTemplate } from '@/blocks/templates'
import { useWorkspaceCredentials } from '@/hooks/queries/credentials'
import { useIntegrationAccess } from '@/hooks/use-integration-access'
import { useOAuthReturnRouter } from '@/hooks/use-oauth-return'
import { usePermissionConfig } from '@/hooks/use-permission-config'

interface IntegrationBlockDetailProps {
  integration: Integration
  workspaceId: string
}

/**
 * Shows integration content only when the viewer's resolved policy permits it.
 * Restricted integrations show access and request status, with loading and retry
 * states while that status is being checked.
 */
export function IntegrationBlockDetail({ integration, workspaceId }: IntegrationBlockDetailProps) {
  const { getAccess, availabilityError, isAvailabilityFetching, refetchAvailability } =
    useIntegrationAccess(workspaceId)
  const accessRequests = useWorkspaceAccessRequestFeatures()
  const access = getAccess(integration.type)

  if (availabilityError) {
    return (
      <>
        <IntegrationBlockDetailFallback workspaceId={workspaceId} />
        <ResourceLoadError
          message={getUserFacingErrorMessage(availabilityError, "Couldn't check access")}
          isRetrying={isAvailabilityFetching}
          onRetry={() => void refetchAvailability()}
        />
      </>
    )
  }
  if (access === undefined) return <IntegrationBlockDetailFallback workspaceId={workspaceId} />
  if (isIntegrationPermitted(access)) {
    return <IntegrationBlockDetailContent integration={integration} workspaceId={workspaceId} />
  }

  const accessRequestsError = access === 'requestable' && accessRequests.error && (
    <ResourceLoadError
      message={getUserFacingErrorMessage(accessRequests.error, "Couldn't check access")}
      isRetrying={accessRequests.isFetching}
      onRetry={() => void accessRequests.refetch()}
    />
  )
  const accessRequestsData = isBlockingQueryError(accessRequests) ? undefined : accessRequests.data

  if (access === 'requestable' && !accessRequestsData) {
    return (
      <>
        <IntegrationBlockDetailFallback workspaceId={workspaceId} />
        {accessRequestsError}
      </>
    )
  }

  const requestable = access === 'requestable' && accessRequestsData?.enabled === true

  return (
    <>
      {accessRequestsError}
      <IntegrationAccessNotice
        workspaceId={workspaceId}
        title='Access required'
        description={
          requestable
            ? 'Ask an admin for access'
            : access === 'requestable' && accessRequestsData?.enabled === false
              ? 'Access requests are paused for your organization'
              : 'Your organization restricts this integration'
        }
        action={
          requestable ? (
            <RequestAccessAction
              scope={{ kind: 'workspace', workspaceId }}
              target={{ kind: 'integration', id: integration.type }}
              label={integration.name}
              variant='primary'
            />
          ) : undefined
        }
      />
    </>
  )
}

interface IntegrationAccessNoticeProps {
  workspaceId: string
  title: string
  description: string
  action?: ReactNode
}

function IntegrationAccessNotice({
  workspaceId,
  title,
  description,
  action,
}: IntegrationAccessNoticeProps) {
  return (
    <div className='flex h-full flex-col bg-[var(--bg)]'>
      <div className={PAGE_HEADER_BAR}>
        <ChipLink href={`/workspace/${workspaceId}/integrations`} leftIcon={ArrowLeft}>
          Back
        </ChipLink>
      </div>
      <EmptyState title={title} description={description} action={action} />
    </div>
  )
}

function IntegrationBlockDetailContent({ integration, workspaceId }: IntegrationBlockDetailProps) {
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  useOAuthReturnRouter()
  const router = useRouter()
  const [connectMode, setConnectMode] = useQueryState(connectParam.key, connectParam.parser)
  const Icon = blockTypeToIconMap[integration.type]
  const matchingTemplates = getTemplatesForBlock(integration.type)
  const suggestedSkills = getSuggestedSkillsForBlock(integration.type)
  const oauthService = resolveOAuthServiceForIntegration(integration)
  const {
    integrationAvailability,
    isCapabilityAllowed,
    isLoading: permissionConfigLoading,
  } = usePermissionConfig()
  const canConnectPersonal = isCapabilityAllowed('credentials.personal')
  const { chatEnabled } = useDeploymentShape()
  const availability = integrationAvailability.get(integration.type.toLowerCase())
  const oauthAvailable =
    canConnectPersonal &&
    oauthService?.authType === 'oauth' &&
    (availability?.oauthAvailable ?? true)
  const [oauthOpen, setOAuthOpen] = useState(false)
  const [personalTokenOpen, setPersonalTokenOpen] = useState(false)
  const isGitLab = integration.slug === 'gitlab'
  const deploymentAvailable = availability?.state === 'ready' || availability?.state === 'limited'
  const personalTokenAvailable = canConnectPersonal && isGitLab && deploymentAvailable

  const credentialsQuery = useWorkspaceCredentials({
    workspaceId,
    enabled: Boolean(workspaceId),
  })
  const credentials =
    (isBlockingQueryError(credentialsQuery) ? undefined : credentialsQuery.data) ?? []

  useScrollRestoration(scrollContainerRef, { ready: !credentialsQuery.isPending })

  /**
   * Matches on the service's own id *or* its service-account id, so a family
   * credential lists on every product it powers. Comparing resolved
   * `providerId`s instead hides it from all of them.
   */
  const serviceCredentials = oauthService
    ? credentials.filter(
        (c) =>
          (c.type === 'oauth' || c.type === 'service_account') &&
          c.providerId &&
          credentialProviderMatchesService(c.providerId, oauthService)
      )
    : []
  // GitLab also has personal tokens, which Copilot acts with on the person's behalf.
  const connectedCredentials = isGitLab
    ? [
        ...credentials.filter((c) => c.type === 'personal_token' && c.providerId === 'gitlab'),
        ...serviceCredentials,
      ]
    : serviceCredentials
  const [serviceAccountOpen, setServiceAccountOpen] = useState(false)
  const serviceAccountTarget = useServiceAccountConnectTarget({
    serviceAccountProviderId: oauthService?.serviceAccountProviderId,
    serviceName: oauthService?.serviceName,
    serviceIcon: oauthService?.serviceIcon,
  })
  const hasServiceAccount =
    deploymentAvailable && Boolean(serviceAccountTarget) && !serviceAccountTarget?.hidden
  const serviceAccountConnectLabel = serviceAccountTarget?.label ?? 'Add service account'
  const hasHandledConnectQueryRef = useRef(false)

  useEffect(() => {
    if (hasHandledConnectQueryRef.current || !connectMode || permissionConfigLoading) return

    const availableConnectMode = resolveAvailableConnectMode(connectMode, {
      oauth: Boolean(oauthService) && oauthAvailable,
      serviceAccount: hasServiceAccount,
      personalToken: personalTokenAvailable,
    })
    if (!availableConnectMode) return

    if (availableConnectMode === CONNECT_MODE.oauth) {
      setOAuthOpen(true)
    } else if (availableConnectMode === CONNECT_MODE.personalToken) {
      setPersonalTokenOpen(true)
    } else {
      setServiceAccountOpen(true)
    }

    hasHandledConnectQueryRef.current = true
    void setConnectMode(null, { history: 'replace', scroll: false })
  }, [
    connectMode,
    oauthService,
    oauthAvailable,
    hasServiceAccount,
    personalTokenAvailable,
    permissionConfigLoading,
    setConnectMode,
  ])

  const connectOptions = [
    ...(personalTokenAvailable
      ? [
          {
            value: CONNECT_MODE.personalToken,
            label: 'Add personal token',
            icon: oauthService?.serviceIcon ?? Icon,
          },
        ]
      : []),
    ...(oauthService && oauthAvailable
      ? [
          {
            value: CONNECT_MODE.oauth,
            label: 'Connect with OAuth',
            icon: oauthService.serviceIcon,
          },
        ]
      : []),
    ...(oauthService && hasServiceAccount
      ? [
          {
            value: CONNECT_MODE.serviceAccount,
            label: serviceAccountConnectLabel,
            icon: serviceAccountTarget?.serviceIcon ?? oauthService.serviceIcon,
          },
        ]
      : []),
  ]

  const singleConnectOption = connectOptions.length === 1 ? connectOptions[0] : undefined

  const handleSelectConnectOption = (value: string) => {
    if (value === CONNECT_MODE.oauth) setOAuthOpen(true)
    else if (value === CONNECT_MODE.serviceAccount) setServiceAccountOpen(true)
    else if (value === CONNECT_MODE.personalToken) setPersonalTokenOpen(true)
  }

  const handleAddInChat = () => {
    storeCuratedPrompt(`Explore ${integration.name}. What can I do?`)
    router.push(`/workspace/${workspaceId}/home`)
  }

  return (
    <div className='flex h-full flex-col bg-[var(--bg)]'>
      <div className={PAGE_HEADER_BAR}>
        <ChipLink href={`/workspace/${workspaceId}/integrations`} leftIcon={ArrowLeft}>
          Back
        </ChipLink>
        <div className={cn('ml-auto', HEADER_ACTION_CLUSTER)}>
          {connectOptions.length > 1 ? (
            <ChipDropdown
              leftIcon={Plus}
              placeholder='Add to Sim'
              showSelectedCheck={false}
              options={connectOptions}
              onChange={handleSelectConnectOption}
              matchTriggerWidth={false}
            />
          ) : singleConnectOption ? (
            <Chip
              leftIcon={Plus}
              onClick={() => handleSelectConnectOption(singleConnectOption.value)}
            >
              {singleConnectOption.value === CONNECT_MODE.oauth
                ? 'Add to Sim'
                : singleConnectOption.label}
            </Chip>
          ) : oauthService ? (
            <Badge>Unavailable</Badge>
          ) : chatEnabled ? (
            <Chip leftIcon={Plus} onClick={handleAddInChat}>
              Add to Sim
            </Chip>
          ) : null}
        </div>
      </div>
      {personalTokenAvailable && (
        <ConnectPersonalTokenModal
          open={personalTokenOpen}
          onOpenChange={setPersonalTokenOpen}
          workspaceId={workspaceId}
        />
      )}
      {oauthService && oauthAvailable && (
        <ConnectOAuthModal
          mode='connect'
          origin='integrations'
          open={oauthOpen}
          onOpenChange={setOAuthOpen}
          workspaceId={workspaceId}
          providerId={oauthService.providerId}
          requiredScopes={oauthService.requiredScopes}
          serviceName={oauthService.serviceName}
          serviceIcon={oauthService.serviceIcon}
          requireDataverseEnvironment={integration.type === 'microsoft_dynamics_365'}
        />
      )}
      {hasServiceAccount && serviceAccountTarget && (
        <ConnectServiceAccountModal
          open={serviceAccountOpen}
          onOpenChange={setServiceAccountOpen}
          workspaceId={workspaceId}
          serviceAccountProviderId={serviceAccountTarget.serviceAccountProviderId}
          atlassianProduct={oauthService?.providerId === 'confluence' ? 'confluence' : 'jira'}
          serviceName={serviceAccountTarget.serviceName}
          serviceIcon={serviceAccountTarget.serviceIcon}
          oauthServiceId={oauthService?.providerId}
        />
      )}
      <Resource.Body width='page' ref={scrollContainerRef} className='gap-8'>
        <CredentialDetailHeading
          leading={
            Icon ? (
              <BrandIcon icon={Icon} className='size-8 shrink-0' />
            ) : (
              <div
                className={cn(RESOURCE_TILE_BASE, getTileIconColorClass(integration.bgColor))}
                style={{ background: integration.bgColor }}
              >
                {integration.name.charAt(0)}
              </div>
            )
          }
          title={integration.name}
          subtitle={integration.description}
        />

        {credentialsQuery.error && (
          <ResourceLoadError
            message={getUserFacingErrorMessage(
              credentialsQuery.error,
              "Couldn't load connected accounts"
            )}
            isRetrying={credentialsQuery.isFetching}
            onRetry={() => void credentialsQuery.refetch()}
          />
        )}

        {connectedCredentials.length > 0 && (
          <IntegrationSection label='Connected'>
            {connectedCredentials.map((credential) => (
              <ActivityRow
                key={credential.id}
                leading={Icon && <BrandIcon icon={Icon} />}
                title={credential.displayName}
                detail={credential.description || resolveCredentialDisplay(credential).subtitle}
                href={`/workspace/${workspaceId}/integrations/connected/${credential.id}`}
              />
            ))}
          </IntegrationSection>
        )}

        {suggestedSkills.length > 0 && (
          <IntegrationSkillsSection
            skills={suggestedSkills}
            workspaceId={workspaceId}
            integrationType={integration.type}
          />
        )}

        {/* Every template hands its prompt to Chat, so the section has no destination without it. */}
        {chatEnabled && matchingTemplates.length > 0 && (
          <TemplatesSection
            integration={integration}
            templates={matchingTemplates}
            workspaceId={workspaceId}
          />
        )}
      </Resource.Body>
    </div>
  )
}

interface TemplatesSectionProps {
  integration: Integration
  templates: readonly OwnedBlockTemplate[]
  workspaceId: string
}

/**
 * The icon a template row leads with: the first integration it brings beside this page's (its
 * owner, then the others it names), so twenty rows don't repeat this page's logo. A template that
 * uses only this integration shows this integration.
 */
function templateIntegrationIcon(template: OwnedBlockTemplate, pageType: string) {
  const pageBase = stripVersionSuffix(pageType)
  const other = [template.ownerType, ...(template.alsoIntegrations ?? [])].find(
    (type) => stripVersionSuffix(type) !== pageBase && blockTypeToIconMap[type]
  )
  return blockTypeToIconMap[other ?? pageType]
}

function TemplatesSection({ integration, templates, workspaceId }: TemplatesSectionProps) {
  const router = useRouter()

  // Each template hands its prompt to the home page chat rather than linking.
  const handleSelect = (prompt: string) => {
    storeCuratedPrompt(prompt)
    router.push(`/workspace/${workspaceId}/home`)
  }

  return (
    <IntegrationSection label='Templates'>
      {templates.map((template) => {
        const Icon = templateIntegrationIcon(template, integration.type)
        return (
          <ActivityRow
            key={template.title}
            leading={Icon && <BrandIcon icon={Icon} />}
            title={template.title}
            detail={template.prompt}
            onOpen={() => handleSelect(template.prompt)}
            aria-label={`Use template ${template.title}`}
          />
        )
      })}
    </IntegrationSection>
  )
}
