'use client'

import { useState } from 'react'
import {
  CheckboxRow,
  ChipCombobox,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  type ComboboxOption,
} from '@sim/emcn'
import { getUserFacingErrorMessage, isApiClientError } from '@/lib/api/client/errors'
import { readRetiredItemBlockers } from '@/lib/api/contracts/retired-workspaces'
import type {
  MovableRetiredItemKind,
  RetiredItemBlocker,
  RetiredItemDependencyKind,
} from '@/lib/api/contracts/v2/retired-workspaces'
import { countLabel } from '@/lib/core/utils/count-label'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  useMoveRetiredWorkspaceItems,
  useOrganizationWorkspaceDirectory,
} from '@/hooks/queries/organization-workspaces'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

/** An item picked in the report, kept with its name while its row is off screen. */
export interface SelectedItem {
  kind: MovableRetiredItemKind
  id: string
  name: string
  /** A table that starts workflows, which stay behind. */
  startsWorkflows: boolean
}

const DEPENDENCY_LABELS: Record<RetiredItemDependencyKind, string> = {
  workflow: 'workflow',
  knowledge_base: 'knowledge base',
  table: 'table',
  file: 'file',
  credential: 'account',
  environment_variable: 'secret',
  mcp_server: 'MCP server',
  custom_tool: 'custom tool',
  skill: 'skill',
  sandbox: 'sandbox',
  folder: 'folder',
  custom_block: 'custom block',
}

/** What a workflow uses that stays behind, by what can be done about each. */
function workflowMissingText(missing: RetiredItemBlocker['missing']): string {
  const named = (list: RetiredItemBlocker['missing']) =>
    list.map(({ kind, name }) => `${name} (${DEPENDENCY_LABELS[kind]})`).join(', ')
  const accounts = missing.filter(({ kind }) => kind === 'credential')
  const secrets = missing.filter(({ kind }) => kind === 'environment_variable')
  const others = missing.filter(
    ({ kind }) => kind !== 'credential' && kind !== 'environment_variable'
  )
  return [
    others.length > 0
      ? `Uses ${named(others)}. Move ${others.length === 1 ? 'it' : 'them'} too`
      : null,
    secrets.length > 0
      ? `Add ${secrets.map(({ name }) => name).join(', ')} to the destination's secrets`
      : null,
    accounts.length > 0
      ? `Uses ${accounts.map(({ name }) => name).join(', ')}, connected in this workspace`
      : null,
  ]
    .filter(Boolean)
    .join('. ')
}

/** Why one item stays, and what to do about it where something can be done. */
function blockerText({ kind, reason, missing }: RetiredItemBlocker): string {
  switch (reason) {
    case 'missing_dependency': {
      const names = missing.map(({ name }) => name).join(', ')
      if (kind === 'table')
        return `A column runs ${names}. Move ${missing.length === 1 ? 'it' : 'them'} too`
      if (kind === 'workflow') return workflowMissingText(missing)
      return missing.some(({ kind }) => kind === 'credential')
        ? `Its connector uses ${names}, an account that can't be moved`
        : `Shows ${names}. Move ${missing.length === 1 ? 'that' : 'those'} too`
    }
    case 'not_found':
      return 'No longer in this workspace'
    case 'already_moved':
      return 'Already moved to another workspace'
    case 'busy':
      return kind === 'workflow'
        ? "It's still running. Try again later"
        : kind === 'table'
          ? "It's still importing, exporting or running. Try again later"
          : 'Its documents are still being synced, imported or indexed. Try again later'
    case 'search_index':
      return "The workspace's search index can't be moved"
    case 'source_permissions':
      return "Its access follows the connected source, which can't be moved"
    case 'too_large':
      return kind === 'workflow'
        ? 'Too many values to check what it uses. Transfer the workspace instead'
        : 'Too large to move. Transfer the workspace instead'
    case 'unchecked_content':
      return 'Too much markup to check which files it shows. Transfer the workspace instead'
    case 'too_many_documents':
      return 'Too many documents or versions to move together. Select fewer items'
  }
}

interface MoveItemsModalProps {
  organizationId: string
  workspaceId: string
  items: SelectedItem[]
  /** Gets the items a refused move found gone, which can no longer be unpicked from the list. */
  onClose: (gone: RetiredItemBlocker[]) => void
  onMoved: () => void
}

/** Moves the picked items to a team or member workspace, found by a server-side search. */
export function MoveItemsModal({
  organizationId,
  workspaceId,
  items,
  onClose,
  onMoved,
}: MoveItemsModalProps) {
  const [target, setTarget] = useState<ComboboxOption | null>(null)
  const [search, setSearch] = useState('')
  const term = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const team = useOrganizationWorkspaceDirectory(organizationId, 'team', term)
  const member = useOrganizationWorkspaceDirectory(organizationId, 'member', term)
  const move = useMoveRetiredWorkspaceItems()

  const waiting = search.trim() !== term || team.isPlaceholderData || member.isPlaceholderData
  const optionsOf = (directory: typeof team): ComboboxOption[] =>
    waiting || directory.isRefetchError
      ? []
      : (directory.data?.pages ?? []).flatMap((page) =>
          page.workspaces.map((row) => ({
            value: row.id,
            label: row.name,
            detail: row.member?.email,
          }))
        )
  const teamOptions = optionsOf(team)
  /** Listed after every team workspace, so that loading more of those moves nothing on screen. */
  const memberOptions = team.hasNextPage ? [] : optionsOf(member)
  if (target && ![...teamOptions, ...memberOptions].some(({ value }) => value === target.value))
    teamOptions.unshift({ ...target, hidden: true })
  const loading = team.hasNextPage ? team : member

  const blockers = isApiClientError(move.error) ? readRetiredItemBlockers(move.error.body) : null
  /** Offered only when every refusal is an account it would clear, and nothing else. */
  const clearable =
    blockers !== null && blockers.length > 0 && blockers.every((blocker) => blocker.clearable)
  const [clearCredentials, setClearCredentials] = useState(false)
  const close = () => {
    if (move.isPending) return
    onClose(
      (blockers ?? []).filter(({ reason }) => reason === 'not_found' || reason === 'already_moved')
    )
  }

  return (
    <ChipModal
      open
      size='sm'
      srTitle='Move items'
      dismissDisabled={move.isPending}
      onOpenChange={(next) => !next && close()}
    >
      <ChipModalHeader onClose={close} closeDisabled={move.isPending}>
        Move {countLabel(items.length, 'item')}
      </ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='custom'
          title='Destination'
          hint={
            [
              items.some((item) => item.kind === 'file')
                ? 'Public links to the files stop working'
                : null,
              items.some((item) => item.kind === 'workflow')
                ? "Workflows arrive undeployed. Files from past runs won't be available"
                : null,
              items.some((item) => item.startsWorkflows)
                ? 'Workflows left behind no longer start when the tables change'
                : null,
            ]
              .filter(Boolean)
              .join('. ') || undefined
          }
          required
          submitOnEnter={false}
        >
          {(aria) => (
            <ChipCombobox
              {...aria}
              options={[]}
              groups={[
                { section: 'Team', items: teamOptions },
                { section: 'Member', items: memberOptions },
              ]}
              value={target?.value ?? ''}
              onChange={(value) => {
                const option = [...teamOptions, ...memberOptions].find(
                  (candidate) => candidate.value === value
                )
                if (!option) return
                setTarget(option)
                /** What is missing depends on the destination, so an earlier refusal no longer holds. */
                move.reset()
                setClearCredentials(false)
              }}
              placeholder='Select workspace'
              aria-label='Destination'
              searchable
              searchMode='server'
              searchMaxLength={200}
              onSearchChange={setSearch}
              searchPlaceholder='Search workspaces…'
              isLoading={waiting || team.isPending || member.isPending}
              hasMore={loading.hasNextPage && !waiting}
              isLoadingMore={loading.isFetchingNextPage}
              onLoadMore={() => void loading.fetchNextPage()}
              error={
                (team.error ?? member.error) &&
                getUserFacingErrorMessage(team.error ?? member.error, "Couldn't load workspaces")
              }
              emptyMessage={term ? 'No matching workspaces' : 'No workspaces'}
              disabled={move.isPending}
              dropdownWidth='trigger'
              align='start'
              className='w-full'
            />
          )}
        </ChipModalField>
        {clearable ? (
          <ChipModalField type='custom' title='Accounts to reconnect' submitOnEnter={false}>
            <div className='flex flex-col gap-2'>
              <ul className='flex flex-col gap-2'>
                {blockers.map((blocker) => (
                  <li key={`${blocker.kind}:${blocker.id}`} className='flex flex-col text-sm'>
                    <span className='break-words text-[var(--text-primary)]'>
                      {blocker.name ?? items.find((item) => item.id === blocker.id)?.name}
                    </span>
                    <span className='text-caption break-words text-[var(--text-muted)]'>
                      Uses {blocker.missing.map(({ name }) => name).join(', ')}, connected in this
                      workspace
                    </span>
                  </li>
                ))}
              </ul>
              <CheckboxRow
                bleed
                id='move-clear-credentials'
                size='sm'
                checked={clearCredentials}
                disabled={move.isPending}
                onCheckedChange={(checked) => setClearCredentials(checked === true)}
              >
                <span className='text-sm text-[var(--text-primary)]'>
                  Move without these accounts. They're removed from the items, and the destination
                  connects its own
                </span>
              </CheckboxRow>
            </div>
          </ChipModalField>
        ) : blockers ? (
          <ChipModalField type='custom' title="Can't be moved" submitOnEnter={false}>
            <ul className='flex flex-col gap-2'>
              {blockers.map((blocker) => (
                <li key={`${blocker.kind}:${blocker.id}`} className='flex flex-col text-sm'>
                  <span className='break-words text-[var(--text-primary)]'>
                    {blocker.name ?? items.find((item) => item.id === blocker.id)?.name}
                  </span>
                  <span className='text-caption break-words text-[var(--text-muted)]'>
                    {blockerText(blocker)}
                  </span>
                </li>
              ))}
            </ul>
          </ChipModalField>
        ) : (
          <ChipModalError>
            {move.error && getUserFacingErrorMessage(move.error, "Couldn't move items. Try again")}
          </ChipModalError>
        )}
      </ChipModalBody>
      <ChipModalFooter
        onCancel={close}
        cancelDisabled={move.isPending}
        primaryAction={{
          label: move.isPending ? 'Moving…' : 'Move',
          disabled: move.isPending || !target || (clearable && !clearCredentials),
          onClick: () => {
            if (!target) return
            move.mutate(
              {
                organizationId,
                workspaceId,
                targetWorkspaceId: target.value,
                items: items.map(({ kind, id }) => ({ kind, id })),
                clearCredentials: clearable && clearCredentials,
              },
              { onSuccess: onMoved }
            )
          },
        }}
      />
    </ChipModal>
  )
}
