'use client'

import { useEffect, useRef, useState } from 'react'
import { ActivityRow, ChipDropdown, EmptyLine } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { noop } from '@sim/utils/helpers'
import { stripVersionSuffix } from '@sim/utils/string'
import { useRouter } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { useWorkspaceAccessRequestFeatures } from '@/components/access-requests/permission-access-boundary'
import { RequestAccessAction } from '@/components/access-requests/request-access-action'
import { DetailsPage } from '@/components/details-header/details-header'
import { QueryLoadError } from '@/components/resource-states'
import type { SettingsAction } from '@/components/settings/settings-header'
import { readableData } from '@/lib/api/client/errors'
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
        <QueryLoadError
          query={{
            error: availabilityError,
            isFetching: isAvailabilityFetching,
            refetch: refetchAvailability,
          }}
          fallback="Couldn't check access"
        />
      </>
    )
  }
  if (access === undefined) return <IntegrationBlockDetailFallback workspaceId={workspaceId} />
  if (isIntegrationPermitted(access)) {
    return <IntegrationBlockDetailContent integration={integration} workspaceId={workspaceId} />
  }

  const accessRequestsError = access === 'requestable' && accessRequests.error && (
    <QueryLoadError query={accessRequests} fallback="Couldn't check access" />
  )
  const accessRequestsData = readableData(accessRequests)

  if (access === 'requestable' && !accessRequestsData) {
    return (
      <>
        <IntegrationBlockDetailFallback workspaceId={workspaceId} />
        {accessRequestsError}
      </>
    )
  }

  const requestable = access === 'requestable' && accessRequestsData?.enabled === true

  const Icon = blockTypeToIconMap[integration.type]
  return (
    <>
      {accessRequestsError}
      <DetailsPage
        backHref={`/workspace/${workspaceId}/integrations`}
        subject={{
          title: integration.name,
          detail: integration.description,
          leading: Icon ? <BrandIcon icon={Icon} /> : undefined,
          controls: requestable ? (
            <RequestAccessAction
              scope={{ kind: 'workspace', workspaceId }}
              target={{ kind: 'integration', id: integration.type }}
              label={integration.name}
            />
          ) : undefined,
        }}
      >
        <EmptyLine>
          {requestable
            ? 'Access required. Ask an admin for access'
            : access === 'requestable' && accessRequestsData?.enabled === false
              ? 'Access requests are paused for your organization'
              : 'Your organization restricts this integration'}
        </EmptyLine>
      </DetailsPage>
    </>
  )
}

function IntegrationBlockDetailContent({ integration, workspaceId }: IntegrationBlockDetailProps) {
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  useOAuthReturnRouter()
  const router = useRouter()
  const [connectMode, setConnectMode] = useQueryState(connectParam.key, connectParam.parser)
  const Icon = blockTypeToIconMap[integration.type]
  const matchingTemplates = templatesForPage(integration.type)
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
  const credentials = readableData(credentialsQuery) ?? []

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

  /** One way to connect is the action itself, named Connect for OAuth; none leaves it disabled with why. */
  const connectAction: SettingsAction | undefined = singleConnectOption
    ? {
        id: 'connect',
        label:
          singleConnectOption.value === CONNECT_MODE.oauth ? 'Connect' : singleConnectOption.label,
        icon: Plus,
        onSelect: () => handleSelectConnectOption(singleConnectOption.value),
      }
    : oauthService && !connectOptions.length && !permissionConfigLoading
      ? {
          id: 'connect',
          label: 'Connect',
          icon: Plus,
          disabled: true,
          disabledReason: canConnectPersonal
            ? 'Unavailable in this deployment'
            : "Your organization doesn't allow personal accounts",
          onSelect: noop,
        }
      : !oauthService && chatEnabled
        ? { id: 'connect', label: 'Add to Sim', icon: Plus, onSelect: handleAddInChat }
        : undefined

  return (
    <DetailsPage
      backHref={`/workspace/${workspaceId}/integrations`}
      scrollRef={scrollContainerRef}
      subject={{
        title: integration.name,
        detail: integration.description,
        leading: Icon ? <BrandIcon icon={Icon} /> : undefined,
        controls:
          connectOptions.length > 1 ? (
            <ChipDropdown
              leftIcon={Plus}
              placeholder='Connect'
              showSelectedCheck={false}
              options={connectOptions}
              onChange={handleSelectConnectOption}
              matchTriggerWidth={false}
            />
          ) : undefined,
        actions: connectAction && [connectAction],
      }}
    >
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
      {credentialsQuery.error && (
        <QueryLoadError query={credentialsQuery} fallback="Couldn't load connected accounts" />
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
    </DetailsPage>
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

/**
 * The templates an integration's page lists: its own first, then others that bring at most one other
 * app beside it, so a page leads with what it is about rather than every workflow that mentions it.
 */
function templatesForPage(pageType: string): OwnedBlockTemplate[] {
  const pageBase = stripVersionSuffix(pageType)
  const own: OwnedBlockTemplate[] = []
  const shared: OwnedBlockTemplate[] = []
  for (const template of getTemplatesForBlock(pageType)) {
    const apps = new Set(
      [template.ownerType, ...(template.alsoIntegrations ?? [])].map(stripVersionSuffix)
    )
    if (apps.size > 2) continue
    if (stripVersionSuffix(template.ownerType) === pageBase) own.push(template)
    else shared.push(template)
  }
  return [...own, ...shared]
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
