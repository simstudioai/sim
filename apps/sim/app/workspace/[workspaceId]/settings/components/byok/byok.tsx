'use client'

import { useMemo } from 'react'
import { ChipTag } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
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
import { ScalewayIcon } from '@/components/icons/scaleway'
import { ThinkingMachinesIcon } from '@/components/icons/thinking-machines'
import { canMutateWorkspaceSettingsSection } from '@/components/settings/navigation'
import { type BYOKProviderId, maxByokKeysForProvider } from '@/lib/api/contracts/byok-keys'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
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
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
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
    description: 'LLM calls and Knowledge Base embeddings',
    placeholder: 'sk-...',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    icon: AnthropicIcon,
    description: 'LLM calls',
    placeholder: 'sk-ant-...',
  },
  {
    id: 'google',
    name: 'Google',
    icon: GeminiIcon,
    description: 'LLM calls',
    placeholder: 'Enter your API key',
  },
  {
    id: 'mistral',
    name: 'Mistral',
    icon: MistralIcon,
    description: 'LLM calls and Knowledge Base OCR',
    placeholder: 'Enter your API key',
  },
  {
    id: 'zai',
    name: 'Z.ai',
    icon: ZaiIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Z.ai API key',
  },
  {
    id: 'cohere',
    name: 'Cohere',
    icon: CohereIcon,
    description: 'Embeddings and Knowledge Base reranking',
    placeholder: 'Enter your Cohere API key',
  },
  {
    id: 'xai',
    name: 'xAI',
    icon: xAIIcon,
    description: 'LLM calls',
    placeholder: 'xai-...',
  },
  {
    id: 'kimi',
    name: 'Kimi',
    icon: KimiIcon,
    description: 'LLM calls',
    placeholder: 'sk-...',
  },
  {
    id: 'typesafe',
    name: 'TypeSafe',
    icon: TypeSafeIcon,
    description: 'Jev evaluation models',
    placeholder: 'Enter your TypeSafe API key',
  },
  {
    id: 'fireworks',
    name: 'Fireworks',
    icon: FireworksIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Fireworks API key',
  },
  {
    id: 'together',
    name: 'Together AI',
    icon: TogetherIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Together AI API key',
  },
  {
    id: 'baseten',
    name: 'Baseten',
    icon: BasetenIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Baseten API key',
  },
  {
    id: 'nebius',
    name: 'Nebius',
    icon: NebiusIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Nebius Token Factory API key',
  },
  {
    id: 'ollama-cloud',
    name: 'Ollama Cloud',
    icon: OllamaIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Ollama API key',
  },
  {
    id: 'vercel-ai-gateway',
    name: 'Vercel AI Gateway',
    icon: VercelIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Vercel AI Gateway API key',
  },
  {
    id: 'scaleway',
    name: 'Scaleway',
    icon: ScalewayIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Scaleway secret key',
    projectIdPlaceholder: 'Optional, uses your default Project',
  },
  {
    id: 'litellm',
    name: 'LiteLLM',
    icon: LitellmIcon,
    description: 'OpenAI-compatible endpoint',
    placeholder: 'Enter your API key',
    baseUrlPlaceholder: 'https://litellm.example.com',
  },
  {
    id: 'kie',
    name: 'Kie',
    icon: KieIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Kie API key',
  },
  {
    id: 'thinkingmachines',
    name: 'Thinking Machines',
    icon: ThinkingMachinesIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Thinking Machines Tinker API key',
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    icon: MiniMaxIcon,
    description: 'LLM calls',
    placeholder: 'Enter your MiniMax API key',
  },
  {
    id: 'alibaba',
    name: 'Alibaba Cloud',
    icon: QwenIcon,
    description: 'LLM calls',
    placeholder: 'Enter your Model Studio (Singapore) API key',
  },
  {
    id: 'falai',
    name: 'Fal.ai',
    icon: FalIcon,
    description: 'Image and video generation',
    placeholder: 'Enter your Fal.ai API key',
  },
  {
    id: 'firecrawl',
    name: 'Firecrawl',
    icon: FirecrawlIcon,
    description: 'Web scraping, crawling, search, and extraction',
    placeholder: 'Enter your Firecrawl API key',
  },
  {
    id: 'exa',
    name: 'Exa',
    icon: ExaAIIcon,
    description: 'AI-powered search and research',
    placeholder: 'Enter your Exa API key',
  },
  {
    id: 'context_dev',
    name: 'Context.dev',
    icon: ContextDevIcon,
    description: 'Web scraping, crawling, search, and brand intelligence',
    placeholder: 'Enter your Context.dev API key',
  },
  {
    id: 'tinyfish',
    name: 'TinyFish',
    icon: TinyFishIcon,
    description: 'Web agent automation, search, and page fetching',
    placeholder: 'Enter your TinyFish API key',
  },
  {
    id: 'serper',
    name: 'Serper',
    icon: SerperIcon,
    description: 'Google search API',
    placeholder: 'Enter your Serper API key',
  },
  {
    id: 'linkup',
    name: 'Linkup',
    icon: LinkupIcon,
    description: 'Web search and content retrieval',
    placeholder: 'Enter your Linkup API key',
  },
  {
    id: 'parallel_ai',
    name: 'Parallel AI',
    icon: ParallelIcon,
    description: 'Web search, extraction, and deep research',
    placeholder: 'Enter your Parallel AI API key',
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    icon: PerplexityIcon,
    description: 'AI-powered chat and web search',
    placeholder: 'pplx-...',
  },
  {
    id: 'jina',
    name: 'Jina AI',
    icon: JinaAIIcon,
    description: 'Web reading and search',
    placeholder: 'jina_...',
  },
  {
    id: 'google_cloud',
    name: 'Google Cloud',
    icon: GoogleIcon,
    description: 'Translate, Maps, PageSpeed, and Books APIs',
    placeholder: 'Enter your Google Cloud API key',
  },
  {
    id: 'brandfetch',
    name: 'Brandfetch',
    icon: BrandfetchIcon,
    description: 'Brand assets, logos, colors, and company info',
    placeholder: 'Enter your Brandfetch API key',
  },
  {
    id: 'hunter',
    name: 'Hunter',
    icon: HunterIOIcon,
    description: 'Email finder, verification, and domain search',
    placeholder: 'Enter your Hunter.io API key',
  },
  {
    id: 'peopledatalabs',
    name: 'People Data Labs',
    icon: PeopleDataLabsIcon,
    description: 'Person and company enrichment, search, and identity',
    placeholder: 'Enter your People Data Labs API key',
  },
  {
    id: 'findymail',
    name: 'Findymail',
    icon: FindymailIcon,
    description: 'Email finder, verification, and phone lookup',
    placeholder: 'Enter your Findymail API key',
  },
  {
    id: 'prospeo',
    name: 'Prospeo',
    icon: ProspeoIcon,
    description: 'Person and company enrichment and search',
    placeholder: 'Enter your Prospeo API key',
  },
  {
    id: 'wiza',
    name: 'Wiza',
    icon: WizaIcon,
    description: 'Prospect search, individual reveal, and company enrichment',
    placeholder: 'Enter your Wiza API key',
  },
  {
    id: 'datagma',
    name: 'Datagma',
    icon: DatagmaIcon,
    description: 'Email, phone, person, and company enrichment',
    placeholder: 'Enter your Datagma API key',
  },
  {
    id: 'dropcontact',
    name: 'Dropcontact',
    icon: DropcontactIcon,
    description: 'GDPR-compliant contact enrichment and email finding',
    placeholder: 'Enter your Dropcontact API key',
  },
  {
    id: 'leadmagic',
    name: 'LeadMagic',
    icon: LeadMagicIcon,
    description: 'Email finding, validation, and B2B profile enrichment',
    placeholder: 'Enter your LeadMagic API key',
  },
  {
    id: 'icypeas',
    name: 'Icypeas',
    icon: IcypeasIcon,
    description: 'Email finding and verification',
    placeholder: 'Enter your Icypeas API key',
  },
  {
    id: 'enrow',
    name: 'Enrow',
    icon: EnrowIcon,
    description: 'Email finding and verification',
    placeholder: 'Enter your Enrow API key',
  },
  {
    id: 'zerobounce',
    name: 'ZeroBounce',
    icon: ZeroBounceIcon,
    description: 'Real-time email validation and deliverability checks',
    placeholder: 'Enter your ZeroBounce API key',
  },
  {
    id: 'neverbounce',
    name: 'NeverBounce',
    icon: NeverBounceIcon,
    description: 'Real-time email verification and list cleaning',
    placeholder: 'Enter your NeverBounce API key',
  },
  {
    id: 'millionverifier',
    name: 'MillionVerifier',
    icon: MillionVerifierIcon,
    description: 'Real-time email verification and deliverability checks',
    placeholder: 'Enter your MillionVerifier API key',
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
      'scaleway',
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

  const activeQueryData = isOrganizationScope ? organizationKeys.data : workspaceKeys.data
  const activeKeys = activeQueryData?.keys
  const isLoading = isOrganizationScope
    ? organizationKeys.isLoading
    : workspaceKeys.isLoading || isPermissionLoading
  const keysError = isOrganizationScope ? organizationKeys.error : workspaceKeys.error
  const isSaving = isOrganizationScope
    ? upsertOrganizationKey.isPending
    : upsertWorkspaceKey.isPending
  const isDeleting = isOrganizationScope
    ? deleteOrganizationKey.isPending
    : deleteWorkspaceKey.isPending
  const isMutating =
    upsertWorkspaceKey.isPending ||
    deleteWorkspaceKey.isPending ||
    upsertOrganizationKey.isPending ||
    deleteOrganizationKey.isPending

  const capabilities: BYOKManagerCapabilities = isOrganizationScope
    ? {
        add: organizationKeys.data?.entitled === true,
        update: organizationKeys.data?.entitled === true,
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
    if (inheritedStatus.isError) return offered

    const inheritedProviderIds = new Set(inheritedStatus.data?.inheritedProviderIds ?? [])
    if (inheritedProviderIds.size === 0) return offered

    return offered.map((provider) =>
      inheritedProviderIds.has(provider.id)
        ? { ...provider, badge: <ChipTag variant='gray'>Inherited from organization</ChipTag> }
        : provider
    )
  }, [
    hosted,
    inheritedStatus.data?.inheritedProviderIds,
    inheritedStatus.isError,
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

  const description = isOrganizationScope
    ? organizationKeys.data?.entitled === false
      ? 'Organization keys need an active organization plan. Without one, they are not used and can only be deleted.'
      : 'Used by every workspace without its own key.'
    : inheritedStatus.isError
      ? 'Inherited key status unavailable. Refresh to try again.'
      : undefined

  const keyUsageDescription = isOrganizationScope
    ? (providerId: string) =>
        isPiSupportedProvider(providerId)
          ? 'Pi coding agents can read this key in workspaces without their own.'
          : undefined
    : undefined

  const lastKeyDeleteMessage = isOrganizationScope
    ? 'Workspaces using this key will switch to another key if one is available.'
    : 'This workspace will switch to another key if one is available.'

  return (
    <SettingsPanel
      actions={
        canSelectOrganization
          ? [
              {
                id: 'byok-scope-workspace',
                text: 'Workspace',
                active: effectiveScope === 'workspace',
                onSelect: () => void setRequestedScope('workspace'),
                disabled: isMutating,
              },
              {
                id: 'byok-scope-organization',
                text: 'Organization',
                active: effectiveScope === 'organization',
                onSelect: () => void setRequestedScope('organization'),
                disabled: isMutating,
              },
            ]
          : undefined
      }
    >
      {keysError && activeQueryData === undefined ? (
        <SettingsEmptyState>
          {getErrorMessage(keysError, 'Failed to load provider keys')}
        </SettingsEmptyState>
      ) : (
        <BYOKKeyManager
          key={`${workspaceId}:${effectiveScope}:${hostOrganizationId ?? 'none'}`}
          multiKey
          providers={providers}
          sections={sections}
          keysByProvider={keysByProvider}
          maxKeysForProvider={maxByokKeysForProvider}
          isLoading={isLoading}
          isSaving={isSaving}
          isDeleting={isDeleting}
          capabilities={capabilities}
          description={description}
          keyUsageDescription={keyUsageDescription}
          lastKeyDeleteMessage={lastKeyDeleteMessage}
          searchTerm={searchTerm}
          onSearchTermChange={setSearchTerm}
          onSaveKey={async ({ providerId, apiKey, baseUrl, projectId, keyId, name }) => {
            if (isOrganizationScope && organizationQueryId) {
              await upsertOrganizationKey.mutateAsync({
                organizationId: organizationQueryId,
                providerId: providerId as BYOKProviderId,
                apiKey,
                baseUrl,
                projectId,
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
              projectId,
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
    </SettingsPanel>
  )
}
