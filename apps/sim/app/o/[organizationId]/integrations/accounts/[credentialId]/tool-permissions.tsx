'use client'

import { ChipInput, ChipLink, ChipSelect, ChipSwitch, Info, toast } from '@sim/emcn'
import { ArrowLeft, Search } from '@sim/emcn/icons'
import { useQueryStates } from 'nuqs'
import type {
  AssistantToolPermissionsResponse,
  UpdateAssistantToolPermissionsBody,
} from '@/lib/api/contracts/assistant-actions'
import { getCustomSourceIcon } from '@/lib/credential-groups/custom-source-icon'
import { CUSTOM_MCP_CONNECTOR_ID } from '@/lib/credential-groups/managed-mcp-connectors'
import { resolveCredentialDisplay } from '@/lib/integrations/credential-display'
import { organizationRoutes } from '@/lib/navigation/paths'
import { integrationViewParsers } from '@/app/o/[organizationId]/integrations/search-params'
import {
  CredentialDetailHeading,
  CredentialDetailLayout,
} from '@/app/workspace/[workspaceId]/components/credential-detail'
import { IntegrationTile } from '@/app/workspace/[workspaceId]/integrations/components/integrations-showcase'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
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

export function AccountToolPermissions({
  organizationId,
  credentialId,
}: AccountToolPermissionsProps) {
  return (
    <CredentialDetailLayout
      back={
        <ChipLink href={organizationRoutes(organizationId).integrations} leftIcon={ArrowLeft}>
          Integrations
        </ChipLink>
      }
    >
      <AccountToolPermissionsContent
        organizationId={organizationId}
        credentialId={credentialId}
        showHeading
      />
    </CredentialDetailLayout>
  )
}

interface AccountToolPermissionsContentProps extends AccountToolPermissionsProps {
  showHeading?: boolean
}

export function AccountToolPermissionsContent({
  organizationId,
  credentialId,
  showHeading = false,
}: AccountToolPermissionsContentProps) {
  const query = useAssistantToolPermissions(organizationId, credentialId)
  const update = useUpdateAssistantToolPermissions(organizationId, credentialId)
  const [{ tools: search }, setParams] = useQueryStates(integrationViewParsers)
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setParams({ tools: value }, options)
  )
  const data = query.data
  const display = !data
    ? undefined
    : data.account.customSource
      ? {
          detailTitle: data.account.customSource.name,
          blockType: CUSTOM_MCP_CONNECTOR_ID,
          icon: getCustomSourceIcon(data.account.customSource.iconUrl),
        }
      : resolveCredentialDisplay({ ...data.account, type: 'managed_oauth' })
  const save = (change: UpdateAssistantToolPermissionsBody['change']) => {
    if (!data || update.isPending) return
    update.mutate(
      { revision: data.revision, toolsVersion: data.toolsVersion, change },
      { onError: (error) => toast.error(error.message) }
    )
  }

  return (
    <>
      {query.error ? (
        <SettingsQueryErrorState
          error={query.error}
          fallback='Failed to load tool permissions'
          isRetrying={query.isFetching}
          onRetry={() => void query.refetch()}
          variant='inline'
        />
      ) : !data ? (
        <SettingsEmptyState variant='inline'>Loading tool permissions...</SettingsEmptyState>
      ) : (
        <div className='flex flex-col gap-7'>
          {(showHeading || !data.canAutoApprove || !data.account.active) && (
            <div className='flex flex-col gap-3'>
              {showHeading && (
                <CredentialDetailHeading
                  title={display?.detailTitle ?? data.account.providerId}
                  subtitle={data.account.displayName}
                  leading={
                    display?.icon ? (
                      <IntegrationTile blockType={display.blockType} icon={display.icon} />
                    ) : undefined
                  }
                />
              )}
              {!data.canAutoApprove && (
                <p className='text-small text-[var(--text-muted)]'>
                  Your organization requires approval before tools run.
                </p>
              )}
              {!data.account.active && (
                <p className='text-small text-[var(--text-muted)]'>
                  This account is disconnected or paused. Reconnect it to allow tools automatically.
                </p>
              )}
            </div>
          )}
          {data.tools.length > 0 && (
            <ChipInput
              icon={Search}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder='Search tools'
              aria-label='Search tools'
            />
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
          {data.tools.length === 0 && (
            <SettingsEmptyState variant='inline'>No Assistant tools available</SettingsEmptyState>
          )}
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
        <ChipSelect
          options={options}
          value={groupValue}
          placeholder='Mixed'
          disabled={pending}
          aria-label={`${label} permission`}
          onChange={(value) => {
            const option = POLICY_OPTIONS.find((entry) => entry.value === value)
            if (option) onChange({ kind: 'group', effect, policy: option.value })
          }}
        />
      }
    >
      {visible.map((tool) => (
        <div
          key={tool.toolId}
          className='flex flex-col items-start gap-3 py-3 sm:flex-row sm:items-center sm:justify-between'
        >
          <div className='flex min-w-0 flex-1 items-center gap-2'>
            <span className='text-small text-[var(--text-body)]'>{tool.name}</span>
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
      {!visible.length && <SettingsEmptyState variant='inline'>No tools found</SettingsEmptyState>}
    </SettingsSection>
  )
}
