'use client'

import { ChipDropdown, ChipSwitch, EmptyLine, Info, SearchField } from '@sim/emcn'
import { useQueryStates } from 'nuqs'
import { DetailsPage } from '@/components/details-header/details-header'
import { QueryLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
import { toastError } from '@/lib/api/client/error-toast'
import { readableData } from '@/lib/api/client/errors'
import type {
  AssistantToolPermissionsResponse,
  UpdateAssistantToolPermissionsBody,
} from '@/lib/api/contracts/assistant-actions'
import { resolveCredentialDisplay } from '@/lib/integrations/credential-display'
import { organizationRoutes } from '@/lib/navigation/paths'
import { integrationViewParsers } from '@/app/o/[organizationId]/integrations/search-params'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { BrandIcon } from '@/blocks/brand-icon'
import {
  useAssistantToolPermissions,
  useUpdateAssistantToolPermissions,
} from '@/hooks/queries/assistant-actions'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'

const POLICY_OPTIONS = [
  { value: 'allow', label: 'Allow' },
  { value: 'ask', label: 'Ask' },
  { value: 'block', label: 'Block' },
] as const
const TOOL_GROUPS = [
  { effect: 'read', label: 'Read-only tools' },
  { effect: 'write', label: 'Write tools' },
] as const

interface AccountToolPermissionsProps {
  organizationId: string
  credentialId: string
}

/** One account's tool permissions as its own page: Back, the account, then its tools. */
export function AccountToolPermissions({
  organizationId,
  credentialId,
}: AccountToolPermissionsProps) {
  const data = readableData(useAssistantToolPermissions(organizationId, credentialId))
  const display = data
    ? resolveCredentialDisplay({ ...data.account, type: 'managed_oauth' })
    : undefined
  return (
    <DetailsPage
      backHref={organizationRoutes(organizationId).integrations}
      subject={
        data && {
          title: display?.detailTitle ?? data.account.providerId,
          detail: data.account.displayName,
          leading: display?.icon ? <BrandIcon icon={display.icon} /> : undefined,
        }
      }
    >
      <AccountToolPermissionsContent
        organizationId={organizationId}
        credentialId={credentialId}
        standalone
      />
    </DetailsPage>
  )
}

interface AccountToolPermissionsContentProps extends AccountToolPermissionsProps {
  /** Its own page, which says it is loading; inside an integration's page it loads quietly. */
  standalone?: boolean
}

export function AccountToolPermissionsContent({
  organizationId,
  credentialId,
  standalone = false,
}: AccountToolPermissionsContentProps) {
  const query = useAssistantToolPermissions(organizationId, credentialId)
  const update = useUpdateAssistantToolPermissions(organizationId, credentialId)
  const [{ tools: search }, setParams] = useQueryStates(integrationViewParsers)
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setParams({ tools: value }, options)
  )
  const data = readableData(query)
  const save = (change: UpdateAssistantToolPermissionsBody['change']) => {
    if (!data || update.isPending) return
    update.mutate(
      { revision: data.revision, change },
      {
        onError: (error) => toastError("Couldn't save tool permissions", error),
      }
    )
  }

  return (
    <>
      {query.error && <QueryLoadError query={query} fallback="Couldn't load tool permissions" />}
      {!data ? (
        !query.error && standalone && <LoadingStatus>Loading tool permissions…</LoadingStatus>
      ) : (
        <div className='flex flex-col gap-7'>
          {(!data.canAutoApprove || !data.account.active) && (
            <div className='flex flex-col gap-3'>
              {!data.canAutoApprove && (
                <p className='text-caption text-[var(--text-muted)]'>
                  Your organization requires approval before tools run
                </p>
              )}
              {!data.account.active && (
                <p className='text-caption text-[var(--text-muted)]'>
                  This account is disconnected or paused. Reconnect it to allow tools automatically.
                </p>
              )}
            </div>
          )}
          {data.tools.length > 0 && (
            <SearchField value={search} onChange={setSearch} placeholder='Search tools…' />
          )}
          {TOOL_GROUPS.map((group) => (
            <ToolPermissionGroup
              key={group.effect}
              {...group}
              data={data}
              search={search}
              pending={update.isPending}
              onChange={save}
            />
          ))}
          {data.tools.length === 0 && <EmptyLine>No Assistant tools available</EmptyLine>}
        </div>
      )}
    </>
  )
}

interface ToolPermissionGroupProps {
  effect: 'read' | 'write'
  label: string
  data: AssistantToolPermissionsResponse
  search: string
  pending: boolean
  onChange: (change: UpdateAssistantToolPermissionsBody['change']) => void
}

function ToolPermissionGroup({
  effect,
  label,
  data,
  search,
  pending,
  onChange,
}: ToolPermissionGroupProps) {
  const tools = data.tools.filter((tool) => tool.effect === effect)
  const query = search.trim().toLowerCase()
  const visible = tools.filter((tool) =>
    `${tool.name} ${tool.description}`.toLowerCase().includes(query)
  )
  if (tools.length === 0) return null
  const groupValue = tools.every((tool) => tool.policy === tools[0].policy)
    ? tools[0].policy
    : undefined
  const options = POLICY_OPTIONS.map((option) => ({
    ...option,
    disabled: option.value === 'allow' && (!data.canAutoApprove || !data.account.active),
  }))
  return (
    <SettingsSection
      label={`${label} (${tools.length})`}
      action={
        <ChipDropdown
          options={options}
          value={groupValue}
          placeholder='Mixed'
          disabled={pending}
          aria-label={`${label} permission`}
          onChange={(value) => {
            const option = POLICY_OPTIONS.find((entry) => entry.value === value)
            if (option) onChange({ kind: 'group', effect, policy: option.value })
          }}
          matchTriggerWidth={false}
        />
      }
    >
      {visible.map((tool) => (
        <div
          key={tool.toolId}
          className='flex flex-col items-start gap-3 py-3 sm:flex-row sm:items-center sm:justify-between'
        >
          <div className='flex min-w-0 flex-1 items-center gap-2'>
            <span className='text-sm text-[var(--text-primary)]'>{tool.name}</span>
            {tool.description && (
              <Info side='top' className='shrink-0'>
                {tool.description}
              </Info>
            )}
          </div>
          <ChipSwitch
            className='max-w-full shrink-0'
            options={options}
            value={tool.policy}
            disabled={pending}
            aria-label={`${tool.name} permission`}
            onChange={(policy) => onChange({ kind: 'tool', toolId: tool.toolId, policy })}
          />
        </div>
      ))}
      {!visible.length && <EmptyLine>No matching tools</EmptyLine>}
    </SettingsSection>
  )
}
