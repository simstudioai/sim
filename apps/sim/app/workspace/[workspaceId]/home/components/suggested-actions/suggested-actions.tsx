'use client'

import { useMemo, useState } from 'react'
import { INTEGRATION_METADATA } from '@sim/deployment-config/integration-metadata'
import { ArrowRight, cn, OverflowText } from '@sim/emcn'
import { Table } from '@sim/emcn/icons'
import { stripVersionSuffix } from '@sim/utils/string'
import { useParams, useRouter } from 'next/navigation'
import { HomeSection } from '@/components/home/home-section'
import { GmailIcon, SlackIcon } from '@/components/icons'
import { isIntegrationPermitted } from '@/lib/integrations/access'
import {
  resolveOAuthServiceForIntegration,
  resolveOAuthServiceForSlug,
} from '@/lib/integrations/oauth-service'
import { isServiceConnected, type ServiceProviderIdentity } from '@/lib/oauth/utils'
import { captureEvent } from '@/lib/posthog/client'
import { ConnectOAuthModal } from '@/app/workspace/[workspaceId]/components/connect-oauth-modal'
import { unconnectedIntegrations } from '@/app/workspace/[workspaceId]/home/components/suggested-actions/connect-candidates'
import type {
  Action,
  ActionIcon,
  OAuthConnectTarget,
} from '@/app/workspace/[workspaceId]/home/components/suggested-actions/types'
import { weightedSample } from '@/app/workspace/[workspaceId]/home/components/suggested-actions/weighted-sample'
import {
  CONNECT_MODE,
  CONNECT_QUERY_PARAM,
} from '@/app/workspace/[workspaceId]/integrations/connect-route'
import { BrandIcon } from '@/blocks/brand-icon'
import { BLOCK_TEMPLATES } from '@/blocks/generated/templates'
import type { ModuleTag } from '@/blocks/types'
import { useWorkspaceCredentials } from '@/hooks/queries/credentials'
import { useKnowledgeBasesQuery } from '@/hooks/queries/kb/knowledge'
import { useOAuthConnections } from '@/hooks/queries/oauth/connections'
import { useTablesList } from '@/hooks/queries/tables'
import { useIntegrationAccess } from '@/hooks/use-integration-access'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { usePostHog } from '@/hooks/use-posthog'

/** Lookup block type by catalog slug. */
const TYPE_BY_SLUG: ReadonlyMap<string, string> = new Map(
  INTEGRATION_METADATA.map((i) => [i.slug, i.type])
)

/**
 * A scored suggestion candidate derived from the block template catalog (plus
 * a few generic table starters). `service` is set when the owning block
 * connects through a saved credential, enabling connectivity-aware scoring.
 */
interface Candidate {
  id: string
  /** Diversity key — at most one suggestion per block is ever shown. */
  blockType: string
  /** Every integration the prompt names; empty for a table starter. */
  integrationTypes: readonly string[]
  label: string
  prompt: string
  icon: ActionIcon
  modules: readonly ModuleTag[]
  featured: boolean
  popular: boolean
  service: ServiceProviderIdentity | null
}

/** Generic table starters for workspaces without integration context. */
const TABLE_STARTERS: readonly Candidate[] = [
  { label: 'Create a CRM with sample data', prompt: 'Create a CRM with sample data.' },
  { label: 'Build a project tracker', prompt: 'Build a project tracker table.' },
  { label: 'Create a content calendar', prompt: 'Create a content calendar table.' },
  { label: 'Build an expense tracker', prompt: 'Build an expense tracker table.' },
  { label: 'Create a bug tracker', prompt: 'Create a bug tracker table.' },
].map(({ label, prompt }, i) => ({
  id: `table-starter-${i}`,
  blockType: `table-starter-${i}`,
  integrationTypes: [],
  label,
  prompt,
  icon: Table,
  modules: ['tables'] as const,
  featured: false,
  popular: true,
  service: null,
}))

/**
 * The full suggestion pool, built once at module load from the curated block
 * template catalog (`BLOCK_TEMPLATES`). Each block's templates are hand-written
 * catalog prompts; the owning block links a template to its integration so
 * connectivity can inform scoring. Blocks without a catalog entry (internal
 * blocks) are skipped. Catalog types may carry version suffixes (`gmail_v2`)
 * while template-catalog keys are base types (`gmail`), so the integration map
 * is keyed by both forms.
 */
const CANDIDATES: readonly Candidate[] = (() => {
  const integrationByType = new Map(
    INTEGRATION_METADATA.flatMap((i) => [
      [i.type, i] as const,
      [stripVersionSuffix(i.type), i] as const,
    ])
  )
  const out: Candidate[] = [...TABLE_STARTERS]
  for (const [blockType, templates] of Object.entries(BLOCK_TEMPLATES)) {
    const integration = integrationByType.get(blockType)
    if (!integration) continue
    const service = resolveOAuthServiceForIntegration(integration)
    for (const [i, template] of templates.entries()) {
      out.push({
        id: `${blockType}-${i}`,
        blockType,
        integrationTypes: [
          integration.type,
          ...(template.alsoIntegrations ?? []).flatMap(
            (type) => integrationByType.get(type)?.type ?? []
          ),
        ],
        label: template.title,
        prompt: template.prompt,
        icon: template.icon as ActionIcon,
        modules: template.modules,
        featured: template.featured ?? false,
        popular: template.category === 'popular',
        service,
      })
    }
  }
  return out
})()

/** Template count per block type — a data-driven popularity proxy for connect rows. */
const TEMPLATE_COUNT_BY_TYPE: ReadonlyMap<string, number> = (() => {
  const counts = new Map<string, number>()
  for (const c of CANDIDATES) {
    if (c.service) counts.set(c.blockType, (counts.get(c.blockType) ?? 0) + 1)
  }
  return counts
})()

/** What the viewer may be offered here, so no suggestion leads to a refusal. */
interface OfferPolicy {
  isIntegrationOffered: (blockType: string) => boolean
  canConnect: boolean
  /** Modules the viewer may not build in, which a prompt would ask Chat to do. */
  withheldModules: ReadonlySet<ModuleTag>
}

function isCandidateOffered(candidate: Candidate, policy: OfferPolicy): boolean {
  return (
    !candidate.modules.some((module) => policy.withheldModules.has(module)) &&
    candidate.integrationTypes.every(policy.isIntegrationOffered)
  )
}

interface Signals {
  connectedProviders: ReadonlySet<string>
  hasTables: boolean
  hasKnowledgeBases: boolean
}

/**
 * Scores a candidate against workspace signals. Connected-provider prompts get
 * the largest boost — they are runnable immediately, with no OAuth detour —
 * while unconnected OAuth prompts are discounted (but kept, since they still
 * teach capability). Resource gaps nudge the mix: workspaces without tables
 * see more table starters; workspaces that already run knowledge bases see
 * fewer "create a knowledge base" prompts.
 */
function scoreCandidate(c: Candidate, signals: Signals): number {
  let weight = 1
  if (c.featured) weight *= 3
  if (c.popular) weight *= 1.5
  if (c.service) {
    weight *= isServiceConnected(signals.connectedProviders, c.service) ? 4 : 0.4
  }
  if (c.modules.includes('tables') && !signals.hasTables) weight *= 1.5
  if (c.modules.includes('knowledge-base') && signals.hasKnowledgeBases) weight *= 0.6
  return weight
}

const EMPTY_CREDENTIALS: NonNullable<ReturnType<typeof useWorkspaceCredentials>['data']> = []
const EMPTY_SERVICES: NonNullable<ReturnType<typeof useOAuthConnections>['data']> = []

type ServiceInfo = NonNullable<ReturnType<typeof useOAuthConnections>['data']>[number]

function toPromptAction(c: Candidate): Action {
  return { kind: 'prompt', id: c.id, label: c.label, icon: c.icon, prompt: c.prompt }
}

function toIntegrationAction(service: ServiceInfo, slug: string): Action {
  return {
    kind: 'integration',
    id: `integrate-${service.providerId}`,
    label: `Integrate with ${service.name}`,
    icon: service.icon,
    slug,
  }
}

/**
 * Builds a fresh set of four suggested actions: "Integrate with X" rows for
 * unconnected services (weighted by how many catalog templates the service
 * has — a data-driven popularity proxy), then prompt rows weighted by
 * {@link scoreCandidate}. At most one prompt per block keeps the set diverse.
 * Workspaces with at least one connection get a single connect row and three
 * prompts; fresh workspaces get two of each.
 */
function computeActions(
  services: readonly ServiceInfo[],
  signals: Signals,
  policy: OfferPolicy
): Action[] {
  const connectCandidates = policy.canConnect
    ? unconnectedIntegrations(
        services,
        signals.connectedProviders,
        INTEGRATION_METADATA.filter(({ type }) => policy.isIntegrationOffered(type))
      )
    : []
  const connectCount = signals.connectedProviders.size === 0 ? 2 : 1
  const integrations = weightedSample(
    connectCandidates,
    connectCount,
    ({ slug }) =>
      (TEMPLATE_COUNT_BY_TYPE.get(stripVersionSuffix(TYPE_BY_SLUG.get(slug) ?? '')) ?? 0) + 1
  ).map(({ service, slug }) => toIntegrationAction(service, slug))

  const isReachable = (c: Candidate) =>
    policy.canConnect || !c.service || isServiceConnected(signals.connectedProviders, c.service)
  const scored = CANDIDATES.filter((c) => isCandidateOffered(c, policy) && isReachable(c))
    .map((c) => ({ c, weight: scoreCandidate(c, signals) }))
    .filter((entry) => entry.weight > 0)
  const prompts: Action[] = []
  const usedBlockTypes = new Set<string>()
  while (prompts.length < 4 - integrations.length) {
    const available = scored.filter((entry) => !usedBlockTypes.has(entry.c.blockType))
    const [pick] = weightedSample(available, 1, (entry) => entry.weight)
    if (!pick) break
    usedBlockTypes.add(pick.c.blockType)
    prompts.push(toPromptAction(pick.c))
  }

  return [...integrations, ...prompts]
}

const INITIAL_PROMPTS: readonly Candidate[] = [
  TABLE_STARTERS[0],
  ...CANDIDATES.filter((c) => c.blockType === 'github' && c.featured).slice(0, 1),
]

/**
 * Initial actions rendered on first paint, before the OAuth, credentials and access queries
 * resolve. For a viewer with no connections whose policy allows all of them this is also the
 * final result, so the section never flashes. Everyone else briefly sees this before the
 * recompute replaces it.
 */
const INITIAL_ACTIONS: Action[] = [
  {
    kind: 'integration',
    id: 'integrate-slack',
    label: 'Integrate with Slack',
    icon: SlackIcon,
    slug: 'slack',
  },
  {
    kind: 'integration',
    id: 'integrate-gmail',
    label: 'Integrate with Gmail',
    icon: GmailIcon,
    slug: 'gmail',
  },
  ...INITIAL_PROMPTS.map(toPromptAction),
]

/** The integrations {@link INITIAL_ACTIONS} names. */
const INITIAL_INTEGRATION_TYPES = INITIAL_ACTIONS.flatMap((action) =>
  action.kind === 'integration' ? (TYPE_BY_SLUG.get(action.slug) ?? []) : []
)

interface SuggestedActionsProps {
  organizationId?: string
  onSelectPrompt: (prompt: string) => void
}

export function SuggestedActions({ onSelectPrompt, organizationId }: SuggestedActionsProps) {
  const params = useParams<{ workspaceId?: string }>()
  const workspaceId = organizationId ? undefined : params.workspaceId
  const posthog = usePostHog()
  const router = useRouter()

  const { data: credentials = EMPTY_CREDENTIALS } = useWorkspaceCredentials({
    workspaceId,
    enabled: Boolean(workspaceId),
  })
  const { data: services = EMPTY_SERVICES } = useOAuthConnections()
  const { data: tables = [] } = useTablesList(workspaceId)
  const { data: knowledgeBases = [] } = useKnowledgeBasesQuery(workspaceId, {
    enabled: Boolean(workspaceId),
  })

  const [expanded, setExpanded] = useState(true)
  /**
   * Collapsible animations are enabled only after the first user toggle, so
   * the initially-open, server-rendered panel appears at full height on first
   * paint instead of replaying the open animation and shifting the input
   * above it.
   */
  const [animationsEnabled, setAnimationsEnabled] = useState(false)
  /**
   * OAuth connect modal target. Setting this opens the modal; setting it back
   * to `null` (via `onOpenChange(false)`) closes it. Mirrors the local-state
   * pattern used by the integrations detail page.
   */
  const [oauthTarget, setOAuthTarget] = useState<OAuthConnectTarget | null>(null)

  const connectedProviders = useMemo(
    () =>
      new Set(
        credentials
          .filter((c) => c.type === 'oauth' || c.type === 'service_account')
          .map((c) => c.providerId)
          .filter((id): id is string => Boolean(id))
      ),
    [credentials]
  )

  const signals = useMemo<Signals>(
    () => ({
      connectedProviders,
      hasTables: tables.length > 0,
      hasKnowledgeBases: knowledgeBases.length > 0,
    }),
    [connectedProviders, tables.length, knowledgeBases.length]
  )

  const { isCapabilityAllowed } = usePermissionConfig()
  const { getAccess, isPending: isAccessPending } = useIntegrationAccess(workspaceId)
  const canConnect =
    isCapabilityAllowed('integrations.manage') && isCapabilityAllowed('credentials.personal')
  const canCreateTable = isCapabilityAllowed('tables.create')
  const canCreateBase = isCapabilityAllowed('knowledge.create')
  const canUseFiles = isCapabilityAllowed('files.use')
  /** Organization chat has no workspace to judge, and a pending policy keeps the first paint. */
  const withheldTypes = useMemo(
    () =>
      !workspaceId || isAccessPending
        ? ''
        : INTEGRATION_METADATA.filter(({ type }) => !isIntegrationPermitted(getAccess(type)))
            .map(({ type }) => type)
            .join(','),
    [workspaceId, isAccessPending, getAccess]
  )
  /** Keyed on the verdict: actions are sampled at random, so a new `getAccess` would reshuffle them. */
  const policy = useMemo<OfferPolicy>(() => {
    const withheld = new Set(withheldTypes.split(','))
    return {
      isIntegrationOffered: (blockType) => !withheld.has(blockType),
      canConnect,
      withheldModules: new Set<ModuleTag>([
        ...(canCreateTable ? [] : (['tables'] as const)),
        ...(canCreateBase ? [] : (['knowledge-base'] as const)),
        ...(canUseFiles ? [] : (['files'] as const)),
      ]),
    }
  }, [withheldTypes, canConnect, canCreateTable, canCreateBase, canUseFiles])

  const actions = useMemo(() => {
    const personalized = services.length > 0 && connectedProviders.size > 0
    const initialOffered =
      policy.canConnect &&
      INITIAL_INTEGRATION_TYPES.every(policy.isIntegrationOffered) &&
      INITIAL_PROMPTS.every((prompt) => isCandidateOffered(prompt, policy))
    if (!personalized && initialOffered) return INITIAL_ACTIONS
    return computeActions(services, signals, policy)
  }, [connectedProviders, services, signals, policy])

  const handleSelect = (action: Action, position: number) => {
    if (workspaceId)
      captureEvent(posthog, 'suggested_action_clicked', {
        workspace_id: workspaceId,
        kind: action.kind,
        action_id: action.id,
        label: action.label,
        position,
        connected_provider_count: connectedProviders.size,
      })
    if (action.kind === 'prompt') {
      onSelectPrompt(action.prompt)
      return
    }
    if (!workspaceId) {
      onSelectPrompt(`${action.label}.`)
      return
    }
    const target = resolveOAuthServiceForSlug(action.slug)
    if (!target) return
    if (target.authType === 'oauth') {
      setOAuthTarget(target)
      return
    }
    router.push(
      `/workspace/${workspaceId}/integrations/${action.slug}?${CONNECT_QUERY_PARAM}=${CONNECT_MODE.serviceAccount}`
    )
  }

  const handleToggleExpanded = () => {
    if (workspaceId)
      captureEvent(posthog, 'suggested_actions_toggled', {
        workspace_id: workspaceId,
        expanded: !expanded,
      })
    setAnimationsEnabled(true)
    setExpanded((prev) => !prev)
  }

  return (
    <>
      <HomeSection
        title='Suggested actions'
        expanded={expanded}
        animationsEnabled={animationsEnabled}
        onToggle={handleToggleExpanded}
      >
        {actions.map((action, i) => {
          const Icon = action.icon
          return (
            <button
              key={action.id}
              type='button'
              onClick={() => handleSelect(action, i)}
              className={cn(
                'flex min-h-11 items-center gap-2 border-[var(--border)] px-2 py-2 text-left transition-colors hover-hover:bg-[var(--surface-5)] md:min-h-0',
                i > 0 && 'border-t'
              )}
            >
              <BrandIcon icon={Icon} className='size-[16px] shrink-0' />
              <OverflowText
                label={action.label}
                className='flex-1 text-[var(--text-body)] text-sm'
                focusTarget='nearest-interactive'
              />
              <ArrowRight className='size-[16px] shrink-0 text-[var(--text-icon)]' />
            </button>
          )
        })}
      </HomeSection>
      {oauthTarget && workspaceId && (
        <ConnectOAuthModal
          mode='connect'
          origin='integrations'
          open
          onOpenChange={(open) => {
            if (!open) setOAuthTarget(null)
          }}
          workspaceId={workspaceId}
          providerId={oauthTarget.providerId}
          requiredScopes={oauthTarget.requiredScopes}
          serviceName={oauthTarget.serviceName}
          serviceIcon={oauthTarget.serviceIcon}
        />
      )}
    </>
  )
}
