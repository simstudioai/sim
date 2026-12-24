'use client'

import type { ComponentType, ReactNode } from 'react'
import { ActivityRow, Avatar, cn, formatChartCompactNumber } from '@sim/emcn'
import {
  AnthropicIcon,
  AzureIcon,
  BasetenIcon,
  BedrockIcon,
  CerebrasIcon,
  DeepseekIcon,
  FireworksIcon,
  GeminiIcon,
  GroqIcon,
  KieIcon,
  KimiIcon,
  LitellmIcon,
  MetaIcon,
  MistralIcon,
  NvidiaIcon,
  OllamaIcon,
  OpenAIIcon,
  OpenRouterIcon,
  SakanaIcon,
  SimAutoIcon,
  TogetherIcon,
  TypeSafeIcon,
  VercelIcon,
  VertexIcon,
  VllmIcon,
  xAIIcon,
  ZaiIcon,
} from '@/components/icons'
import { MiniMaxIcon } from '@/components/icons/minimax'
import { NebiusIcon } from '@/components/icons/nebius'
import { QwenIcon } from '@/components/icons/qwen'
import { ThinkingMachinesIcon } from '@/components/icons/thinking-machines'
import { ResourceLoadError } from '@/components/resource-states'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type {
  OrganizationUsageBreakdown,
  OrganizationUsageBreakdownRow,
  UsageBreakdownDimension,
} from '@/lib/api/contracts/organization-usage'
import {
  type RowAction,
  SettingsRowActions,
} from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { USAGE_TAB_EMPTY_COPY } from '@/ee/organization-usage/constants'

/**
 * Provider brand marks, keyed by the `providerId` the server resolves.
 *
 * Kept here rather than read from `PROVIDER_DEFINITIONS`: that module carries the
 * whole model registry and would land in this settings chunk for two dozen glyphs.
 * The icons themselves come from the same `@/components/icons` module the registry
 * imports, so this is a re-keying, never a second set of artwork.
 *
 * It must list every provider the registry defines, or a model resolving to a
 * missing one renders an unexplained blank where every neighbouring row has a mark
 * — which is how `zai` (GLM) shipped iconless.
 */
const PROVIDER_ICONS: Readonly<Record<string, ComponentType<{ className?: string }>>> = {
  alibaba: QwenIcon,
  anthropic: AnthropicIcon,
  baseten: BasetenIcon,
  bedrock: BedrockIcon,
  cerebras: CerebrasIcon,
  deepseek: DeepseekIcon,
  fireworks: FireworksIcon,
  google: GeminiIcon,
  groq: GroqIcon,
  kie: KieIcon,
  kimi: KimiIcon,
  litellm: LitellmIcon,
  meta: MetaIcon,
  minimax: MiniMaxIcon,
  mistral: MistralIcon,
  nebius: NebiusIcon,
  nvidia: NvidiaIcon,
  ollama: OllamaIcon,
  'ollama-cloud': OllamaIcon,
  openai: OpenAIIcon,
  openrouter: OpenRouterIcon,
  sakana: SakanaIcon,
  thinkingmachines: ThinkingMachinesIcon,
  together: TogetherIcon,
  typesafe: TypeSafeIcon,
  'vercel-ai-gateway': VercelIcon,
  vertex: VertexIcon,
  vllm: VllmIcon,
  xai: xAIIcon,
  zai: ZaiIcon,
  'azure-anthropic': AzureIcon,
  /** Not a registry provider — a BYOK credential kind the breakdown can also emit. */
  'azure-openai': AzureIcon,
  /** Not a provider: the hosted Auto model, which the breakdown keeps as its own row. */
  'sim-auto': SimAutoIcon,
}

interface UsageFigureProps {
  /** Omitted on the `Other` row, which keeps the bar's width so the figures stay in one column. */
  share?: number
  value: string
}

/** The row's figure beside a bar of its share of the total. */
function UsageFigure({ share, value }: UsageFigureProps) {
  return (
    <>
      {share === undefined ? (
        <span className='w-16 shrink-0' aria-hidden='true' />
      ) : (
        <span
          className='h-1 w-16 shrink-0 overflow-hidden rounded-full bg-[var(--border)]'
          aria-hidden='true'
        >
          <span
            className='block h-full rounded-full bg-[var(--brand-blue)]'
            style={{ width: `${Math.max(2, Math.round(share * 100))}%` }}
          />
        </span>
      )}
      <span className='w-18 shrink-0 text-right tabular-nums'>{value}</span>
    </>
  )
}

interface UsageConsumersProps {
  dimension: UsageBreakdownDimension
  /** The list's title, such as `Members` or `Top models`. */
  title: string
  /** Quiet content on the title's line, such as the unit or `View all`. */
  actions?: ReactNode
  /** Undefined while the first read is in flight, when the list renders nothing. */
  breakdown?: OrganizationUsageBreakdown
  error: Error | null
  isRetrying: boolean
  onRetry: () => void
  /** Dims the list while a re-keyed fetch resolves, rather than blanking it. */
  isPlaceholderData?: boolean
  /** Set on Workspaces, where a row drills into that workspace's workflows. */
  onSelectRow?: (row: OrganizationUsageBreakdownRow) => void
  /** Set on Members, where a row can open the shared manage-credits modal. */
  rowActions?: (row: OrganizationUsageBreakdownRow) => RowAction[]
  /**
   * Opens the truncated tail. Omitted when the list is already showing everything the
   * API will return, which is the one case where the `Other` row has nothing to open.
   */
  onExpandOther?: () => void
}

/** A ranking of who or what used credits (or BYOK tokens), with the tail folded into `Other`. */
export function UsageConsumers({
  dimension,
  title,
  actions,
  breakdown,
  error,
  isRetrying,
  onRetry,
  isPlaceholderData,
  onSelectRow,
  rowActions,
  onExpandOther,
}: UsageConsumersProps) {
  if (!breakdown && !error) return null

  const loadBlocked = isBlockingQueryError({ isError: Boolean(error), error, data: breakdown })
  const shown = loadBlocked ? undefined : breakdown
  const loadError = error && (
    <ResourceLoadError
      message={getUserFacingErrorMessage(error, "Couldn't load usage")}
      isRetrying={isRetrying}
      onRetry={onRetry}
    />
  )

  const showTokensOnly = dimension === 'byok'
  const figure = (row: { share?: number; credits: number; tokens?: number }) => (
    <UsageFigure
      share={row.share}
      value={
        showTokensOnly ? formatChartCompactNumber(row.tokens ?? 0) : row.credits.toLocaleString()
      }
    />
  )

  /** Where some rows carry a ⋯, the rest hold its lane so the figures line up. */
  const emptyActionsLane = rowActions ? <span aria-hidden className='w-6 shrink-0' /> : undefined

  return (
    <div className={cn(isPlaceholderData && 'opacity-50 transition-opacity')}>
      {!loadBlocked && loadError}
      <SettingsList
        title={title}
        actions={actions}
        empty={USAGE_TAB_EMPTY_COPY[dimension]}
        status={loadBlocked ? loadError : undefined}
      >
        {shown?.rows.map((row) => {
          const ProviderIcon = row.providerId ? PROVIDER_ICONS[row.providerId] : undefined
          const shared = {
            leading:
              dimension === 'member' ? (
                <Avatar size='sm' name={row.label} src={row.image} aria-hidden />
              ) : ProviderIcon ? (
                <ProviderIcon className='text-[var(--text-icon)]' />
              ) : undefined,
            title: row.label,
            detail:
              dimension === 'workspace' && !row.id
                ? 'Organization-wide activity and deleted workspaces'
                : undefined,
            textMetadata: figure(row),
          }
          const key = `${dimension}-${row.id}`
          if (onSelectRow && row.id)
            return <ActivityRow key={key} {...shared} onOpen={() => onSelectRow(row)} />
          const rowActionList = rowActions && row.id ? rowActions(row) : []
          return (
            <ActivityRow
              key={key}
              {...shared}
              readOnly
              actions={
                rowActionList.length > 0 ? (
                  <SettingsRowActions actions={rowActionList} subject={row.label} />
                ) : (
                  emptyActionsLane
                )
              }
            />
          )
        })}
        {/*
          The truncated tail, named rather than dropped: a ranked list that does not add up to
          the headline figure is how "the numbers are wrong" reports start. It opens in place
          while the API can return more, and is plain past its ceiling.
        */}
        {shown &&
          shown.other.rowCount > 0 &&
          (onExpandOther ? (
            <ActivityRow
              title={`Other (${shown.other.rowCount} more)`}
              textMetadata={figure(shown.other)}
              onOpen={onExpandOther}
            />
          ) : (
            <ActivityRow
              readOnly
              title={`Other (${shown.other.rowCount} more)`}
              textMetadata={figure(shown.other)}
              actions={emptyActionsLane}
            />
          ))}
      </SettingsList>
    </div>
  )
}
