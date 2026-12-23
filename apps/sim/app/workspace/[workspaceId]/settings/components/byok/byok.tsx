'use client'

import { useMemo } from 'react'
import { Badge, ChipLink, ChipTabs, EmptyLine } from '@sim/emcn'
import { useParams } from 'next/navigation'
import { useQueryState } from 'nuqs'
import {
  RequestMoreAccess,
  useCanRequestMore,
} from '@/components/access-requests/request-more-access'
import {
  AnthropicIcon,
  BasetenIcon,
  BrandfetchIcon,
  CohereIcon,
  ContextDevIcon,
  DatagmaIcon,
  DropcontactIcon,
  EnrowIcon,
  ExaAIIcon,
  FalIcon,
  FindymailIcon,
  FirecrawlIcon,
  FireworksIcon,
  GeminiIcon,
  GoogleIcon,
  HunterIOIcon,
  IcypeasIcon,
  JinaAIIcon,
  KieIcon,
  KimiIcon,
  LeadMagicIcon,
  LinkupIcon,
  LitellmIcon,
  MillionVerifierIcon,
  MistralIcon,
  NeverBounceIcon,
  OllamaIcon,
  OpenAIIcon,
  ParallelIcon,
  PeopleDataLabsIcon,
  PerplexityIcon,
  ProspeoIcon,
  SerperIcon,
  TinyFishIcon,
  TogetherIcon,
  TypeSafeIcon,
  VercelIcon,
  WizaIcon,
  xAIIcon,
  ZaiIcon,
  ZeroBounceIcon,
} from '@/components/icons'
import { MiniMaxIcon } from '@/components/icons/minimax'
import { NebiusIcon } from '@/components/icons/nebius'
import { QwenIcon } from '@/components/icons/qwen'
import { ThinkingMachinesIcon } from '@/components/icons/thinking-machines'
import { canMutateWorkspaceSettingsSection } from '@/components/settings/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { type BYOKProviderId, maxByokKeysForProvider } from '@/lib/api/contracts/byok-keys'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { SITE_URL } from '@/lib/core/utils/urls'
import { useWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import {
  byokScopeParam,
  byokScopeUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import {
  BYOKKeyManager,
  type BYOKManagerCapabilities,
  type BYOKManagerKey,
  type BYOKManagerProvider,
  type BYOKProviderSection,
} from '@/app/workspace/[workspaceId]/settings/components/byok/byok-key-manager'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import {
  useBYOKKeys,
  useDeleteBYOKKey,
  useDeleteOrganizationBYOKKey,
  useInheritedBYOKStatus,
  useOrganizationBYOKKeys,
  useUpsertBYOKKey,
  useUpsertOrganizationBYOKKey,
} from '@/hooks/queries/byok-keys'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { isPiSupportedProvider } from '@/providers/pi-providers'

const PROVIDERS: (BYOKManagerProvider & { id: BYOKProviderId })[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    icon: OpenAIIcon,
    description: 'LLM calls and knowledge base embeddings',
    placeholder: 'sk-…',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    icon: AnthropicIcon,
    placeholder: 'sk-ant-…',
  },
  {
    id: 'google',
    name: 'Google',
    icon: GeminiIcon,
  },
  {
    id: 'mistral',
    name: 'Mistral',
    icon: MistralIcon,
    description: 'LLM calls and knowledge base OCR',
  },
  {
    id: 'zai',
    name: 'Z.ai',
    icon: ZaiIcon,
  },
  {
    id: 'cohere',
    name: 'Cohere',
    icon: CohereIcon,
    description: 'Embeddings and knowledge base reranking',
  },
  {
    id: 'xai',
    name: 'xAI',
    icon: xAIIcon,
    placeholder: 'xai-…',
  },
  {
    id: 'kimi',
    name: 'Kimi',
    icon: KimiIcon,
    placeholder: 'sk-…',
  },
  {
    id: 'typesafe',
    name: 'TypeSafe',
    icon: TypeSafeIcon,
    description: 'Jev evaluation models',
  },
  {
    id: 'fireworks',
    name: 'Fireworks',
    icon: FireworksIcon,
  },
  {
    id: 'together',
    name: 'Together AI',
    icon: TogetherIcon,
  },
  {
    id: 'baseten',
    name: 'Baseten',
    icon: BasetenIcon,
  },
  {
    id: 'nebius',
    name: 'Nebius',
    icon: NebiusIcon,
    placeholder: 'Nebius Token Factory API key',
  },
  {
    id: 'ollama-cloud',
    name: 'Ollama Cloud',
    icon: OllamaIcon,
  },
  {
    id: 'vercel-ai-gateway',
    name: 'Vercel AI Gateway',
    icon: VercelIcon,
  },
  {
    id: 'litellm',
    name: 'LiteLLM',
    icon: LitellmIcon,
    description: 'OpenAI-compatible endpoint',
    baseUrlPlaceholder: 'https://litellm.example.com',
  },
  {
    id: 'kie',
    name: 'Kie',
    icon: KieIcon,
  },
  {
    id: 'thinkingmachines',
    name: 'Thinking Machines',
    icon: ThinkingMachinesIcon,
    placeholder: 'Thinking Machines Tinker API key',
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    icon: MiniMaxIcon,
  },
  {
    id: 'alibaba',
    name: 'Alibaba Cloud',
    icon: QwenIcon,
    placeholder: 'Model Studio (Singapore) API key',
  },
  {
    id: 'falai',
    name: 'Fal.ai',
    icon: FalIcon,
  },
  {
    id: 'firecrawl',
    name: 'Firecrawl',
    icon: FirecrawlIcon,
  },
  {
    id: 'exa',
    name: 'Exa',
    icon: ExaAIIcon,
  },
  {
    id: 'context_dev',
    name: 'Context.dev',
    icon: ContextDevIcon,
  },
  {
    id: 'tinyfish',
    name: 'TinyFish',
    icon: TinyFishIcon,
  },
  {
    id: 'serper',
    name: 'Serper',
    icon: SerperIcon,
  },
  {
    id: 'linkup',
    name: 'Linkup',
    icon: LinkupIcon,
  },
  {
    id: 'parallel_ai',
    name: 'Parallel AI',
    icon: ParallelIcon,
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    icon: PerplexityIcon,
    placeholder: 'pplx-…',
  },
  {
    id: 'jina',
    name: 'Jina AI',
    icon: JinaAIIcon,
    placeholder: 'jina_…',
  },
  {
    id: 'google_cloud',
    name: 'Google Cloud',
    icon: GoogleIcon,
  },
  {
    id: 'brandfetch',
    name: 'Brandfetch',
    icon: BrandfetchIcon,
  },
  {
    id: 'hunter',
    name: 'Hunter',
    icon: HunterIOIcon,
  },
  {
    id: 'peopledatalabs',
    name: 'People Data Labs',
    icon: PeopleDataLabsIcon,
  },
  {
    id: 'findymail',
    name: 'Findymail',
    icon: FindymailIcon,
  },
  {
    id: 'prospeo',
    name: 'Prospeo',
    icon: ProspeoIcon,
  },
  {
    id: 'wiza',
    name: 'Wiza',
    icon: WizaIcon,
  },
  {
    id: 'datagma',
    name: 'Datagma',
    icon: DatagmaIcon,
  },
  {
    id: 'dropcontact',
    name: 'Dropcontact',
    icon: DropcontactIcon,
  },
  {
    id: 'leadmagic',
    name: 'LeadMagic',
    icon: LeadMagicIcon,
  },
  {
    id: 'icypeas',
    name: 'Icypeas',
    icon: IcypeasIcon,
  },
  {
    id: 'enrow',
    name: 'Enrow',
    icon: EnrowIcon,
  },
  {
    id: 'zerobounce',
    name: 'ZeroBounce',
    icon: ZeroBounceIcon,
  },
  {
    id: 'neverbounce',
    name: 'NeverBounce',
    icon: NeverBounceIcon,
  },
  {
    id: 'millionverifier',
    name: 'MillionVerifier',
    icon: MillionVerifierIcon,
  },
]

/** The section a group's model provider choices narrow. */
const MODELS_LABEL = 'Models'

/**
 * Provider groupings rendered as labeled sections. Every provider id in
 * {@link PROVIDERS} belongs to exactly one section; rows keep their
 * {@link PROVIDERS} order within each group.
 */
const PROVIDER_SECTIONS: BYOKProviderSection[] = [
  {
    label: MODELS_LABEL,
    ids: [
      'openai',
      'anthropic',
      'google',
      'mistral',
      'zai',
      'cohere',
      'xai',
      'kimi',
      'typesafe',
      'fireworks',
      'together',
      'baseten',
      'nebius',
      'ollama-cloud',
      'vercel-ai-gateway',
      'litellm',
      'kie',
      'thinkingmachines',
      'minimax',
      'alibaba',
      'falai',
    ],
  },
  {
    label: 'Search & web',
    ids: [
      'firecrawl',
      'exa',
      'context_dev',
      'tinyfish',
      'serper',
      'linkup',
      'parallel_ai',
      'perplexity',
      'jina',
      'google_cloud',
    ],
  },
  {
    label: 'Enrichment',
    ids: [
      'brandfetch',
      'hunter',
      'peopledatalabs',
      'findymail',
      'prospeo',
      'wiza',
      'datagma',
      'dropcontact',
      'leadmagic',
      'icypeas',
      'enrow',
      'zerobounce',
      'neverbounce',
      'millionverifier',
    ],
  },
]

const MODEL_VENDOR_IDS = new Set(
  PROVIDER_SECTIONS.filter(({ label }) => label === MODELS_LABEL).flatMap(({ ids }) => ids)
)

/**
 * Whether self-hosted Sim runs anything on a saved key of `providerId`. Tools, which are what the
 * search, enrichment and Fal.ai keys serve, read saved keys only on hosted Sim.
 */
function isUsedSelfHosted(providerId: string): boolean {
  return MODEL_VENDOR_IDS.has(providerId) && providerId !== 'falai'
}

/** A self-hosted deployment's Chat keys are issued by the managed service, not by the deployment. */
const CHAT_KEYS_HREF = `${SITE_URL}/selfhost/settings/chat-keys`

const SCOPE_TABS = [
  { value: 'workspace', label: 'Workspace' },
  { value: 'organization', label: 'Organization' },
] as const

export function BYOK() {
  const params = useParams()
  const workspaceId = (params?.workspaceId as string) || ''
  const hostContext = useWorkspaceHostContext()
  const workspacePermissions = useUserPermissionsContext()
  const { hosted } = useDeploymentShape()
  const { isModelProviderAllowed, isLoading: isPermissionLoading } = usePermissionConfig()
  const canManageWorkspace = canMutateWorkspaceSettingsSection('byok', workspacePermissions)
  const hostOrganizationId = hostContext.hostOrganizationId
  const canSelectOrganization = Boolean(
    hosted && hostOrganizationId && hostContext.viewer.isHostOrganizationAdmin
  )
  const [requestedScope, setRequestedScope] = useQueryState(byokScopeParam.key, {
    ...byokScopeParam.parser,
    ...byokScopeUrlKeys,
  })
  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const effectiveScope =
    requestedScope === 'organization' && canSelectOrganization ? 'organization' : 'workspace'
  const isOrganizationScope = effectiveScope === 'organization'
  const organizationQueryId = isOrganizationScope ? (hostOrganizationId ?? undefined) : undefined
  const inheritedStatusWorkspaceId =
    !isOrganizationScope && hosted && hostOrganizationId ? workspaceId : undefined

  const workspaceKeys = useBYOKKeys(workspaceId)
  const organizationKeys = useOrganizationBYOKKeys(organizationQueryId, {
    enabled: isOrganizationScope,
  })
  const inheritedStatus = useInheritedBYOKStatus(inheritedStatusWorkspaceId)
  const upsertWorkspaceKey = useUpsertBYOKKey()
  const deleteWorkspaceKey = useDeleteBYOKKey()
  const upsertOrganizationKey = useUpsertOrganizationBYOKKey()
  const deleteOrganizationKey = useDeleteOrganizationBYOKKey()

  const activeQuery = isOrganizationScope ? organizationKeys : workspaceKeys
  const keysBlocked = isBlockingQueryError(activeQuery)
  const activeQueryData = keysBlocked ? undefined : activeQuery.data
  const organizationKeysData = isBlockingQueryError(organizationKeys)
    ? undefined
    : organizationKeys.data
  const inheritedStatusData = isBlockingQueryError(inheritedStatus)
    ? undefined
    : inheritedStatus.data
  const activeKeys = activeQueryData?.keys
  const isLoading = isOrganizationScope
    ? organizationKeys.isLoading
    : workspaceKeys.isLoading || isPermissionLoading
  const keysError = isOrganizationScope ? organizationKeys.error : workspaceKeys.error
  const isSaving = isOrganizationScope
    ? upsertOrganizationKey.isPending
    : upsertWorkspaceKey.isPending
  const isMutating =
    upsertWorkspaceKey.isPending ||
    deleteWorkspaceKey.isPending ||
    upsertOrganizationKey.isPending ||
    deleteOrganizationKey.isPending

  const capabilities: BYOKManagerCapabilities = isOrganizationScope
    ? {
        add: organizationKeysData?.entitled === true,
        update: organizationKeysData?.entitled === true,
        delete: true,
      }
    : {
        add: canManageWorkspace,
        update: canManageWorkspace,
        delete: canManageWorkspace,
      }

  const keysByProvider = useMemo(() => {
    const grouped = new Map<string, BYOKManagerKey[]>()
    for (const key of activeKeys ?? []) {
      const providerKeys = grouped.get(key.providerId) ?? []
      providerKeys.push({
        id: key.id,
        name: key.name,
        maskedKey: key.maskedKey,
        baseUrl: key.baseUrl,
      })
      grouped.set(key.providerId, providerKeys)
    }
    return grouped
  }, [activeKeys])

  const providers = useMemo(() => {
    // Organization keys serve every workspace, so no one workspace's group narrows them.
    if (isOrganizationScope) return PROVIDERS

    // A withheld provider that still has a key stays listed, so the key can be removed.
    const offered = PROVIDERS.filter(
      ({ id }) =>
        keysByProvider.has(id) ||
        ((hosted || isUsedSelfHosted(id)) &&
          (!MODEL_VENDOR_IDS.has(id) || isModelProviderAllowed(id)))
    )
    const inheritedProviderIds = new Set(inheritedStatusData?.inheritedProviderIds ?? [])
    if (inheritedProviderIds.size === 0) return offered

    return offered.map((provider) =>
      inheritedProviderIds.has(provider.id)
        ? { ...provider, badge: <Badge>Inherited from organization</Badge> }
        : provider
    )
  }, [
    hosted,
    inheritedStatusData?.inheritedProviderIds,
    isModelProviderAllowed,
    isOrganizationScope,
    keysByProvider,
  ])

  const requestScope = { kind: 'workspace', workspaceId } as const
  const canRequestProvider = useCanRequestMore(requestScope, 'provider', !isOrganizationScope)
  const sections = canRequestProvider
    ? PROVIDER_SECTIONS.map((section) =>
        section.label === MODELS_LABEL
          ? {
              ...section,
              footer: (
                <RequestMoreAccess
                  scope={requestScope}
                  kind='provider'
                  prompt='Need another model provider?'
                />
              ),
            }
          : section
      )
    : PROVIDER_SECTIONS

  const scopeNotice = isOrganizationScope
    ? organizationKeysData?.entitled === false
      ? 'Organization keys need an active organization plan. Without one, they are not used and can only be deleted'
      : 'Used by every workspace without its own key'
    : undefined

  const keyUsageDescription = isOrganizationScope
    ? (providerId: string) =>
        isPiSupportedProvider(providerId)
          ? 'Pi coding agents can read this key in workspaces without their own'
          : undefined
    : undefined

  const lastKeyDeleteMessage = isOrganizationScope
    ? 'Workspaces using this key switch to another key if one is available.'
    : 'This workspace switches to another key if one is available.'

  return (
    <SettingsPanel
      search={{
        value: searchTerm,
        onChange: setSearchTerm,
        placeholder: 'Search providers…',
      }}
    >
      {canSelectOrganization && (
        <ChipTabs
          aria-label='Key scope'
          options={SCOPE_TABS}
          value={effectiveScope}
          onChange={(scope) => {
            if (!isMutating) void setRequestedScope(scope)
          }}
        />
      )}
      {scopeNotice && <EmptyLine>{scopeNotice}</EmptyLine>}
      {!isOrganizationScope && inheritedStatus.isError && (
        <SettingsQueryErrorState
          error={inheritedStatus.error}
          fallback="Couldn't load which keys come from your organization"
          isRetrying={inheritedStatus.isFetching}
          onRetry={() => void inheritedStatus.refetch()}
        />
      )}
      {keysError && (
        <SettingsQueryErrorState
          error={keysError}
          fallback="Couldn't load provider keys"
          isRetrying={activeQuery.isFetching}
          onRetry={() => void activeQuery.refetch()}
        />
      )}
      {!keysBlocked && (
        <BYOKKeyManager
          key={`${workspaceId}:${effectiveScope}:${hostOrganizationId ?? 'none'}`}
          providers={providers}
          sections={sections}
          keysByProvider={keysByProvider}
          maxKeysForProvider={maxByokKeysForProvider}
          isLoading={isLoading}
          isSaving={isSaving}
          capabilities={capabilities}
          keyUsageDescription={keyUsageDescription}
          lastKeyDeleteMessage={lastKeyDeleteMessage}
          searchTerm={searchTerm}
          onSaveKey={async ({ providerId, apiKey, baseUrl, keyId, name }) => {
            if (isOrganizationScope && organizationQueryId) {
              await upsertOrganizationKey.mutateAsync({
                organizationId: organizationQueryId,
                providerId: providerId as BYOKProviderId,
                apiKey,
                baseUrl,
                keyId,
                name,
              })
              return
            }

            await upsertWorkspaceKey.mutateAsync({
              workspaceId,
              providerId: providerId as BYOKProviderId,
              apiKey,
              baseUrl,
              keyId,
              name,
            })
          }}
          onDeleteKey={async (providerId, keyId) => {
            if (isOrganizationScope && organizationQueryId) {
              await deleteOrganizationKey.mutateAsync({
                organizationId: organizationQueryId,
                providerId: providerId as BYOKProviderId,
                keyId,
              })
              return
            }

            await deleteWorkspaceKey.mutateAsync({
              workspaceId,
              providerId: providerId as BYOKProviderId,
              keyId,
            })
          }}
        />
      )}
      {!hosted && (
        <SettingsSection label='Chat'>
          <SettingsRow
            label='Chat keys'
            description='Model-provider keys that power Chat on this deployment'
          >
            <ChipLink
              variant='border-shadow'
              href={CHAT_KEYS_HREF}
              target='_blank'
              rel='noopener noreferrer'
            >
              Manage
            </ChipLink>
          </SettingsRow>
        </SettingsSection>
      )}
    </SettingsPanel>
  )
}
