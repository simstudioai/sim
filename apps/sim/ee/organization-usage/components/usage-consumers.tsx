'use client'

import { type ComponentType, useId, useState } from 'react'
import {
  Avatar,
  Button,
  Chip,
  cn,
  disclosureChevronClass,
  FloatingTooltip,
  formatChartCompactNumber,
  OverflowText,
  Popover,
  PopoverContent,
  PopoverTrigger,
  useFloatingTooltip,
} from '@sim/emcn'
import { ArrowRight, ChevronDown, CircleInfo } from '@sim/emcn/icons'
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
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
import type {
  OrganizationUsageBreakdown,
  OrganizationUsageBreakdownRow,
  UsageBreakdownDimension,
} from '@/lib/api/contracts/organization-usage'
import type { RowAction } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { RESOURCE_ROW_ARROW_CLASSES } from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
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
 * — which is how `zai` (GLM) shipped iconless. `usage-consumers.test.ts` fails when
 * the two drift, so the coverage is checked rather than remembered.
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

interface UsageConsumerRowProps {
  row: OrganizationUsageBreakdownRow
  info?: string
  /** Member rows lead with the member's avatar where other rows show a provider mark. */
  isMember: boolean
  /** BYOK rows carry no cost, so tokens are the only usage they can show. */
  showTokensOnly: boolean
  onSelect?: (row: OrganizationUsageBreakdownRow) => void
  actions?: RowAction[]
  /**
   * Width of the affordance some other row in this list carries, reserved here so
   * every figure stays in one column — including when the only row that carries one
   * is `Other`.
   */
  reservedTrailing?: string
}

/**
 * Width of each trailing affordance, so a list that carries one can reserve the
 * same slot on its `Other` row and keep every figure in one column.
 */
const TRAILING_SLOT_CLASSES = {
  arrow: 'size-4',
  /** The disclosure chevron on an expandable `Other` row, at the default icon size. */
  disclosure: 'size-[14px]',
} as const

/**
 * Geometry of the bespoke tabular usage row — the sanctioned exception to
 * `SettingsResourceRow` in `sim-settings-pages.md`. One definition, so the breakdown
 * rows, the `Other` row, and the events ledger cannot drift apart.
 */
const USAGE_ROW_CLASSES = 'flex w-full items-center gap-2.5 rounded-lg p-2 text-left'

interface UsageInfoProps {
  label: string
  info: string
}

function UsageInfo({ label, info }: UsageInfoProps) {
  const [open, setOpen] = useState(false)
  const tooltipId = useId()
  const tooltip = useFloatingTooltip(() => !open, { revalidateKey: open })

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant='quiet'
          size='icon'
          aria-label={label}
          aria-describedby={!open && tooltip.state.visible ? tooltipId : undefined}
          {...tooltip.handlers}
        >
          <CircleInfo className='size-[14px]' />
        </Button>
      </PopoverTrigger>
      <PopoverContent appearance='tooltip' aria-label={label}>
        {info}
      </PopoverContent>
      {!open && (
        <FloatingTooltip id={tooltipId} role='tooltip' label={info} state={tooltip.state} />
      )}
    </Popover>
  )
}

/**
 * A tabular row, not `SettingsResourceRow` — tabular columns are the sanctioned
 * exception in `sim-settings-pages.md`, alongside billing invoices and credit usage.
 */
function UsageConsumerRow({
  row,
  info,
  isMember,
  showTokensOnly,
  onSelect,
  actions,
  reservedTrailing,
}: UsageConsumerRowProps) {
  const ProviderIcon = row.providerId ? PROVIDER_ICONS[row.providerId] : undefined
  const Row = onSelect ? 'button' : 'div'

  return (
    <Row
      {...(onSelect
        ? {
            type: 'button' as const,
            onClick: () => onSelect(row),
            'aria-label': `Open ${row.label}`,
          }
        : {})}
      className={cn(
        USAGE_ROW_CLASSES,
        onSelect && 'transition-colors hover-hover:bg-[var(--surface-active)]'
      )}
    >
      {isMember ? (
        <Avatar size='xs' name={row.label} src={row.image} aria-hidden />
      ) : (
        ProviderIcon && <ProviderIcon className='size-[14px] shrink-0 text-[var(--text-icon)]' />
      )}
      <div className='flex min-w-0 flex-1 items-center gap-1'>
        <OverflowText
          label={row.label}
          className='text-sm text-[var(--text-body)]'
          focusTarget={onSelect ? 'nearest-interactive' : undefined}
        />
        {info && <UsageInfo label={`About ${row.label.toLowerCase()}`} info={info} />}
      </div>
      {!onSelect && actions?.length ? (
        <span className='flex shrink-0 items-center gap-2'>
          {actions.map((action) => (
            <Chip
              key={action.label}
              onClick={action.onSelect}
              disabled={action.disabled}
              className={action.destructive ? DESTRUCTIVE_HOVER_CLASS : undefined}
            >
              {action.label}
            </Chip>
          ))}
        </span>
      ) : null}
      <div
        className='h-[4px] w-[64px] shrink-0 overflow-hidden rounded-full bg-[var(--border)]'
        aria-hidden='true'
      >
        <div
          className='h-full rounded-full bg-[var(--brand-blue)]'
          style={{ width: `${Math.max(2, Math.round(row.share * 100))}%` }}
        />
      </div>
      <span className='w-[72px] shrink-0 text-right text-caption text-[var(--text-muted)] tabular-nums'>
        {showTokensOnly ? formatChartCompactNumber(row.tokens ?? 0) : row.credits.toLocaleString()}
      </span>
      {onSelect ? (
        <ArrowRight className={RESOURCE_ROW_ARROW_CLASSES} />
      ) : reservedTrailing ? (
        <span className={cn(reservedTrailing, 'shrink-0')} aria-hidden='true' />
      ) : null}
    </Row>
  )
}

interface UsageConsumersProps {
  dimension: UsageBreakdownDimension
  breakdown?: OrganizationUsageBreakdown
  isLoading: boolean
  isError: boolean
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

export function UsageConsumers({
  dimension,
  breakdown,
  isLoading,
  isError,
  isPlaceholderData,
  onSelectRow,
  rowActions,
  onExpandOther,
}: UsageConsumersProps) {
  if (isError) {
    return <SettingsEmptyState variant='inline'>Failed to load usage</SettingsEmptyState>
  }
  if (isLoading || !breakdown) {
    return <SettingsEmptyState variant='inline'>Loading...</SettingsEmptyState>
  }
  if (breakdown.rows.length === 0) {
    return (
      <SettingsEmptyState variant='inline'>{USAGE_TAB_EMPTY_COPY[dimension]}</SettingsEmptyState>
    )
  }

  const showTokensOnly = dimension === 'byok'
  const trailingSlot = onSelectRow
    ? TRAILING_SLOT_CLASSES.arrow
    : onExpandOther
      ? TRAILING_SLOT_CLASSES.disclosure
      : null

  return (
    <div
      className={cn(
        '-mx-2 flex flex-col gap-y-0.5',
        isPlaceholderData && 'opacity-50 transition-opacity'
      )}
    >
      {breakdown.rows.map((row) => (
        <UsageConsumerRow
          key={`${dimension}-${row.id}`}
          row={row}
          info={
            dimension === 'workspace' && !row.id
              ? 'Includes organization-wide activity and charges from deleted workspaces.'
              : undefined
          }
          isMember={dimension === 'member'}
          showTokensOnly={showTokensOnly}
          {...(trailingSlot ? { reservedTrailing: trailingSlot } : {})}
          {...(onSelectRow && row.id ? { onSelect: onSelectRow } : {})}
          {...(rowActions && row.id ? { actions: rowActions(row) } : {})}
        />
      ))}
      {/*
        The truncated tail, named rather than dropped: a ranked list that does not add
        up to the headline figure is how "the numbers are wrong" reports start.

        A button when there is more the API can return, so the tail opens in place.
        Past the API's ceiling it stays a plain row — a control that cannot change
        what you see is worse than no control.
      */}
      {breakdown.other.rowCount > 0 &&
        (() => {
          const OtherRow = onExpandOther ? 'button' : 'div'
          return (
            <OtherRow
              {...(onExpandOther
                ? {
                    type: 'button' as const,
                    onClick: onExpandOther,
                    'aria-label': `Show the remaining ${breakdown.other.rowCount}`,
                  }
                : {})}
              className={cn(
                USAGE_ROW_CLASSES,
                onExpandOther && 'transition-colors hover-hover:bg-[var(--surface-active)]'
              )}
            >
              <span className='min-w-0 flex-1 truncate text-sm text-[var(--text-muted)]'>
                {`Other (${breakdown.other.rowCount} more)`}
              </span>
              <span className='w-[72px] shrink-0 text-right text-caption text-[var(--text-muted)] tabular-nums'>
                {showTokensOnly
                  ? formatChartCompactNumber(breakdown.other.tokens)
                  : breakdown.other.credits.toLocaleString()}
              </span>
              {/*
                Centred in the slot the rows above reserve rather than sized to the
                glyph: with a navigable list the reserved slot is
                wider than the chevron, and drawing it bare pulled this row's figure
                out of the column.
              */}
              {trailingSlot && (
                <span
                  className={cn(trailingSlot, 'flex shrink-0 items-center justify-center')}
                  aria-hidden='true'
                >
                  {onExpandOther && <ChevronDown className={disclosureChevronClass} />}
                </span>
              )}
            </OtherRow>
          )
        })()}
    </div>
  )
}
