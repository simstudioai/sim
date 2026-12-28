'use client'

import { useState } from 'react'
import { Chip, ChipInput, ChipSwitch, Info, toast } from '@sim/emcn'
import { Search } from '@sim/emcn/icons'
import type {
  CustomSourceTool,
  SortCustomSourceToolsBody,
} from '@/lib/api/contracts/custom-search-sources'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { useSortCustomSourceTools } from '@/ee/sim-search/hooks/custom-sources'

type ToolDecisions = SortCustomSourceToolsBody['tools']

const EFFECT_OPTIONS = [
  { value: 'read', label: 'Read' },
  { value: 'write', label: 'Write' },
] as const
const TOOL_GROUPS = [
  { effect: 'read', label: 'Read-only tools' },
  { effect: 'write', label: 'Write tools' },
] as const

type ListedTool = CustomSourceTool & { version: string }

function isListed(tool: CustomSourceTool): tool is ListedTool {
  return tool.version !== null
}

function add(tool: ListedTool, effect: 'read' | 'write') {
  return { name: tool.name, version: tool.version, effect }
}

function matches(tool: CustomSourceTool, query: string) {
  return `${tool.name} ${tool.description}`.toLowerCase().includes(query)
}

interface ToolNameProps {
  tool: CustomSourceTool
}

function ToolName({ tool }: ToolNameProps) {
  return (
    <div className='flex min-w-0 flex-1 items-center gap-2'>
      <span className='text-small break-all text-[var(--text-body)]'>{tool.name}</span>
      {!isListed(tool) && (
        <span className='shrink-0 text-caption text-[var(--text-muted)]'>
          Not in the current list
        </span>
      )}
      {tool.description && (
        <Info side='top' className='shrink-0'>
          {tool.description}
        </Info>
      )}
    </div>
  )
}

const TOOL_ROW =
  'flex flex-col items-start gap-3 py-3 sm:flex-row sm:items-center sm:justify-between'

interface CustomSourceToolsProps {
  organizationId: string
  sourceId: string
  tools: CustomSourceTool[]
}

/** The server's tools: the ones that are off, then the ones in use, by what they can do. */
export function CustomSourceTools({ organizationId, sourceId, tools }: CustomSourceToolsProps) {
  const sort = useSortCustomSourceTools(organizationId, sourceId)
  const [search, setSearch] = useSettingsSearch()
  const query = search.trim().toLowerCase()
  const off = tools.filter(isListed).filter((tool) => tool.effect === null)
  const save = (decisions: ToolDecisions) =>
    sort.mutate(decisions, { onError: (error) => toast.error(error.message) })

  return (
    <>
      {tools.length > 0 && (
        <ChipInput
          icon={Search}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder='Search tools'
          aria-label='Search tools'
        />
      )}
      {off.length > 0 && (
        <OffTools tools={off} query={query} pending={sort.isPending} onSave={save} />
      )}
      {TOOL_GROUPS.map((group) => (
        <ToolGroup
          key={group.effect}
          {...group}
          tools={tools.filter((tool) => tool.effect === group.effect)}
          query={query}
          pending={sort.isPending}
          onSave={save}
        />
      ))}
    </>
  )
}

interface OffToolsProps {
  tools: ListedTool[]
  query: string
  pending: boolean
  onSave: (decisions: ToolDecisions) => void
}

function OffTools({ tools, query, pending, onSave }: OffToolsProps) {
  /** Keyed by version, so a choice made for an older version of a tool is dropped. */
  const [effects, setEffects] = useState<Readonly<Record<string, 'read' | 'write'>>>({})
  const effectOf = (tool: ListedTool) => effects[tool.version] ?? tool.suggestedEffect
  const visible = tools.filter((tool) => matches(tool, query))
  const readOnly = visible.filter((tool) => effectOf(tool) === 'read')
  const addAll = (added: ListedTool[]) => onSave(added.map((tool) => add(tool, effectOf(tool))))
  return (
    <SettingsSection
      label={`Tools that are off (${tools.length})`}
      action={
        visible.length > 1 ? (
          <div className='flex shrink-0 items-center gap-2'>
            {readOnly.length > 0 && readOnly.length < visible.length && (
              <Chip disabled={pending} onClick={() => addAll(readOnly)}>
                {`Add ${readOnly.length} read-only`}
              </Chip>
            )}
            <Chip variant='primary' disabled={pending} onClick={() => addAll(visible)}>
              {`Add ${visible.length} tools`}
            </Chip>
          </div>
        ) : undefined
      }
    >
      {visible.map((tool) => (
        <div key={tool.name} className={TOOL_ROW}>
          <ToolName tool={tool} />
          <div className='flex shrink-0 items-center gap-2'>
            <ChipSwitch
              options={EFFECT_OPTIONS}
              value={effectOf(tool)}
              disabled={pending}
              aria-label={`${tool.name} type`}
              onChange={(effect) =>
                setEffects((current) => ({ ...current, [tool.version]: effect }))
              }
            />
            <Chip
              aria-label={`Add ${tool.name}`}
              disabled={pending}
              onClick={() => onSave([add(tool, effectOf(tool))])}
            >
              Add
            </Chip>
          </div>
        </div>
      ))}
      {!visible.length && <SettingsEmptyState variant='inline'>No tools found</SettingsEmptyState>}
    </SettingsSection>
  )
}

interface ToolGroupProps {
  effect: 'read' | 'write'
  label: string
  tools: CustomSourceTool[]
  query: string
  pending: boolean
  onSave: (decisions: ToolDecisions) => void
}

function ToolGroup({ effect, label, tools, query, pending, onSave }: ToolGroupProps) {
  if (tools.length === 0) return null
  const visible = tools.filter((tool) => matches(tool, query))
  return (
    <SettingsSection label={`${label} (${tools.length})`}>
      {visible.map((tool) => (
        <div key={tool.name} className='flex items-center justify-between gap-3 py-2'>
          <ToolName tool={tool} />
          <RowActionsMenu
            label={`${tool.name} actions`}
            actions={[
              ...(isListed(tool)
                ? [
                    {
                      label: effect === 'read' ? 'Move to write tools' : 'Move to read-only tools',
                      disabled: pending,
                      onSelect: () => onSave([add(tool, effect === 'read' ? 'write' : 'read')]),
                    },
                  ]
                : []),
              {
                label: 'Turn off',
                disabled: pending,
                onSelect: () => onSave([{ name: tool.name, effect: null }]),
              },
            ]}
          />
        </div>
      ))}
      {!visible.length && <SettingsEmptyState variant='inline'>No tools found</SettingsEmptyState>}
    </SettingsSection>
  )
}
