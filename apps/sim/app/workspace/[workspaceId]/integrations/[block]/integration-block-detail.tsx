'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Chip, ChipDropdown, ChipLink, cn } from '@sim/emcn'
import { ArrowLeft, Plus } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { EmptyState } from '@/components/empty-state/empty-state'
import { HEADER_ACTION_CLUSTER, PAGE_HEADER_BAR } from '@/components/page-header-bar'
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
import { RESOURCE_TILE_BASE } from '@/app/workspace/[workspaceId]/components/resource-tile'
import { IntegrationBlockDetailFallback } from '@/app/workspace/[workspaceId]/integrations/[block]/integration-block-detail-fallback'
import { IntegrationSkillsSection } from '@/app/workspace/[workspaceId]/integrations/[block]/integration-skills-section'
import { connectParam } from '@/app/workspace/[workspaceId]/integrations/[block]/search-params'
import { ConnectPersonalTokenModal } from '@/app/workspace/[workspaceId]/integrations/components/connect-personal-token-modal'
import {
  ConnectServiceAccountModal,
  useServiceAccountConnectTarget,
} from '@/app/workspace/[workspaceId]/integrations/components/connect-service-account-modal'
import { IntegrationSection } from '@/app/workspace/[workspaceId]/integrations/components/integration-section'
import { IntegrationTile } from '@/app/workspace/[workspaceId]/integrations/components/integrations-showcase'
import {
  CONNECT_MODE,
  resolveAvailableConnectMode,
} from '@/app/workspace/[workspaceId]/integrations/connect-route'
import { useScrollRestoration } from '@/app/workspace/[workspaceId]/integrations/hooks/use-scroll-restoration'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { getTileIconColorClass } from '@/blocks/icon-color'
import { storeCuratedPrompt } from '@/blocks/integration-matcher'
import { getSuggestedSkillsForBlock } from '@/blocks/skills'
import { getTemplatesForBlock, type ScopedBlockTemplate } from '@/blocks/templates'
import { useWorkspaceAccessRequestFeatures } from '@/ee/access-requests/components/permission-access-boundary'
import { RequestAccessAction } from '@/ee/access-requests/components/request-access-action'
import { useWorkspaceCredentials } from '@/hooks/queries/credentials'
import { useIntegrationAccess } from '@/hooks/use-integration-access'
import { useOAuthReturnRouter } from '@/hooks/use-oauth-return'
import { usePermissionConfig } from '@/hooks/use-permission-config'

/** Maximum number of overlapping icon tiles rendered per template row. */
const TEMPLATE_CLUSTER_MAX = 3 as const

/**
 * Z-index per cluster position so the primary tile reads on top and trailing
 * tiles cascade behind it.
 */
const TEMPLATE_TILE_Z = ['z-30', 'z-20', 'z-10'] as const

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
  const { getAccess, availabilityError, refetchAvailability } = useIntegrationAccess(workspaceId)
  const accessRequests = useWorkspaceAccessRequestFeatures()
  const access = getAccess(integration.type)

  if (availabilityError) {
    return (
      <IntegrationAccessNotice
        workspaceId={workspaceId}
        title='Unable to check access'
        description={availabilityError.message}
        action={<Chip onClick={() => void refetchAvailability()}>Try again</Chip>}
      />
    )
  }
  if (access === undefined) return <IntegrationBlockDetailFallback workspaceId={workspaceId} />
  if (isIntegrationPermitted(access)) {
    return <IntegrationBlockDetailContent integration={integration} workspaceId={workspaceId} />
  }

  if (access === 'requestable') {
    if (accessRequests.isError) {
      return (
        <IntegrationAccessNotice
          workspaceId={workspaceId}
          title='Unable to check access'
          description={accessRequests.error.message}
          action={<Chip onClick={() => void accessRequests.refetch()}>Try again</Chip>}
        />
      )
    }
    if (!accessRequests.data) {
      return <IntegrationBlockDetailFallback workspaceId={workspaceId} />
    }
  }

  const requestable = access === 'requestable' && accessRequests.data?.enabled === true

  return (
    <IntegrationAccessNotice
      workspaceId={workspaceId}
      title='Access required'
      description={
        requestable
          ? 'Ask an admin for access.'
          : access === 'requestable' && accessRequests.data?.enabled === false
            ? 'Access requests are paused for your organization.'
            : 'Your organization restricts this integration.'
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
          Integrations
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

  const { data: credentials = [], isPending: credentialsLoading } = useWorkspaceCredentials({
    workspaceId,
    enabled: Boolean(workspaceId),
  })

  useScrollRestoration(scrollContainerRef, { ready: !credentialsLoading })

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
          Integrations
        </ChipLink>
        <div className={cn('ml-auto', HEADER_ACTION_CLUSTER)}>
          {connectOptions.length > 1 ? (
            <ChipDropdown
              variant='primary'
              leftIcon={Plus}
              placeholder='Add to Sim'
              showSelectedCheck={false}
              options={connectOptions}
              onChange={handleSelectConnectOption}
              matchTriggerWidth={false}
            />
          ) : singleConnectOption ? (
            <Chip
              variant='primary'
              leftIcon={Plus}
              onClick={() => handleSelectConnectOption(singleConnectOption.value)}
            >
              {singleConnectOption.value === CONNECT_MODE.oauth
                ? 'Add to Sim'
                : singleConnectOption.label}
            </Chip>
          ) : oauthService ? (
            <Chip disabled>Unavailable</Chip>
          ) : chatEnabled ? (
            <Chip variant='primary' leftIcon={Plus} onClick={handleAddInChat}>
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
      <div
        ref={scrollContainerRef}
        className='min-h-0 flex-1 overflow-y-auto px-6 [scrollbar-gutter:stable_both-edges]'
      >
        <div className='mx-auto flex max-w-[48rem] flex-col gap-7 pb-3'>
          <div className='flex flex-col gap-3'>
            {Icon ? (
              <IntegrationTile blockType={integration.type} icon={Icon} />
            ) : (
              <div
                className={cn(RESOURCE_TILE_BASE, getTileIconColorClass(integration.bgColor))}
                style={{ background: integration.bgColor }}
              >
                {integration.name.charAt(0)}
              </div>
            )}
            <div className='flex flex-col gap-1'>
              <h1 className='text-[var(--text-body)] text-lg'>{integration.name}</h1>
              <p className='text-[var(--text-muted)] text-md'>{integration.description}</p>
            </div>
          </div>

          {connectedCredentials.length > 0 && (
            <IntegrationSection label='Connected'>
              {connectedCredentials.map((credential) => (
                <SettingsResourceRow
                  key={credential.id}
                  iconVariant='custom'
                  icon={Icon && <IntegrationTile blockType={integration.type} icon={Icon} />}
                  title={credential.displayName}
                  description={
                    credential.description || resolveCredentialDisplay(credential).subtitle
                  }
                  href={`/workspace/${workspaceId}/integrations/connected/${credential.id}`}
                  clickLabel={`Open ${credential.displayName}`}
                  navigable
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

          {/* Every template hands its prompt to Chat, so the section has no
              destination without it. */}
          {chatEnabled && matchingTemplates.length > 0 && (
            <TemplatesSection
              integration={integration}
              templates={matchingTemplates}
              workspaceId={workspaceId}
            />
          )}
        </div>
      </div>
    </div>
  )
}

interface TemplatesSectionProps {
  integration: Integration
  templates: readonly ScopedBlockTemplate[]
  workspaceId: string
}

function TemplatesSection({ integration, templates, workspaceId }: TemplatesSectionProps) {
  const router = useRouter()

  const handleSelect = (prompt: string) => {
    storeCuratedPrompt(prompt)
    router.push(`/workspace/${workspaceId}/home`)
  }

  return (
    <SettingsSection label='Templates'>
      <div className={RESOURCE_LIST_STACK}>
        {templates.map((template) => {
          const blockTypes = [integration.type, ...template.otherBlockTypes].slice(
            0,
            TEMPLATE_CLUSTER_MAX
          )
          return (
            <TemplateRow
              key={template.title}
              blockTypes={blockTypes}
              title={template.title}
              prompt={template.prompt}
              onSelect={handleSelect}
            />
          )
        })}
      </div>
    </SettingsSection>
  )
}

interface TemplateRowProps {
  blockTypes: string[]
  title: string
  prompt: string
  onSelect: (prompt: string) => void
}

/**
 * Template row. Click seeds the home page chat with `prompt` and navigates to the
 * workspace home, matching the `ShowcaseWithExplore` flow — so it activates rather
 * than links, and its leading visual is an overlapping block cluster.
 */
function TemplateRow({ blockTypes, title, prompt, onSelect }: TemplateRowProps) {
  return (
    <SettingsResourceRow
      iconVariant='custom'
      icon={<TemplateIcons blockTypes={blockTypes} />}
      title={title}
      description={prompt}
      onClick={() => onSelect(prompt)}
      clickLabel={`Use template ${title}`}
      navigable
    />
  )
}

interface TemplateIconsProps {
  blockTypes: string[]
}

/**
 * Horizontal overlapping icon cluster. Primary integration (idx === 0) sits
 * left and on top, rendered identically to a bare `IntegrationTile` so it
 * matches `IntegrationItem` outside the templates list with no halo. Trailing
 * tiles cascade behind with negative margin and carry a non-layout-affecting
 * outline whose color tracks the row background exactly — `--bg` at rest and
 * `--surface-active` on row hover via the parent `group`. The outline is
 * visually invisible in both states yet cleanly cuts each silhouette from the
 * tile behind it. `outline` is preferred over `ring` here because it has no
 * `box-shadow` specificity collisions and lets us transition just the
 * `outline-color` token rather than the full shadow stack.
 */
function TemplateIcons({ blockTypes }: TemplateIconsProps) {
  return (
    <span aria-hidden className='flex items-center'>
      {blockTypes.map((bt, idx) => {
        const ToolIcon = blockTypeToIconMap[bt]
        if (!ToolIcon) return null
        const z = TEMPLATE_TILE_Z[idx]
        if (!z) return null
        const isTrailing = idx > 0
        return (
          <span
            key={bt}
            className={cn(
              '[&:not(:first-child)]:-ml-2 relative rounded-xl first:ml-0',
              z,
              isTrailing &&
                'outline outline-2 outline-[var(--bg)] transition-[outline-color] duration-150 group-hover:outline-[var(--surface-active)]'
            )}
          >
            <IntegrationTile blockType={bt} icon={ToolIcon} />
          </span>
        )
      })}
    </span>
  )
}
