'use client'

import { useState } from 'react'
import {
  ChipCombobox,
  ChipDropdown,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  type ChipModalFieldAria,
  ChipModalFooter,
  ChipModalHeader,
  type ComboboxOption,
} from '@sim/emcn'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type { OrganizationAccountWorkspaceAccess } from '@/lib/api/contracts/organization-accounts'
import { isOrganizationCredentialType } from '@/lib/credential-groups/credential-types'
import { ORGANIZATION_ACCOUNT_WORKSPACE_SEARCH_MAX_LENGTH } from '@/lib/credential-groups/limits'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { useOrganizationAccountWorkspaceSearch } from '@/hooks/queries/organization-accounts'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

type Grant = OrganizationAccountWorkspaceAccess['grants'][number]
type Workspace = OrganizationAccountWorkspaceAccess['workspaces'][number]
const ALL_INTEGRATIONS = 'all'

interface OrganizationWorkspaceGrantModalBaseProps {
  credentialTypes: OrganizationAccountWorkspaceAccess['credentialTypes']
  disabled: boolean
  error?: string
  onSave: (grant: Grant) => void
  onClose: () => void
}

interface CreateOrganizationWorkspaceGrantModalProps extends OrganizationWorkspaceGrantModalBaseProps {
  mode: 'create'
  organizationId: string
  /** Whether any workspace has access, which tells an empty search what it means. */
  hasGrants: boolean
}

interface EditOrganizationWorkspaceGrantModalProps extends OrganizationWorkspaceGrantModalBaseProps {
  mode: 'edit'
  grant: Grant
  workspaceName: string
  onRemove: () => void
}

type OrganizationWorkspaceGrantModalProps =
  CreateOrganizationWorkspaceGrantModalProps | EditOrganizationWorkspaceGrantModalProps

/** All integrations is an explicit grant; an empty picker selection never grants access. */
export function OrganizationWorkspaceGrantModal(props: OrganizationWorkspaceGrantModalProps) {
  const { credentialTypes, disabled, error, onSave, onClose } = props
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const workspaceId = props.mode === 'edit' ? props.grant.workspaceId : (workspace?.id ?? '')
  const [access, setAccess] = useState<Grant['access']>(
    props.mode === 'edit' ? props.grant.access : { mode: 'selected', credentialTypes: [] }
  )
  /** Which footer action started the pending save, so only its label turns pending. */
  const [started, setStarted] = useState<'save' | 'remove' | null>(null)
  const title = props.mode === 'create' ? 'Add workspace' : `Edit ${props.workspaceName} access`
  const saving = disabled && started === 'save'
  const [saveLabel, savingLabel] =
    props.mode === 'create' ? ['Add workspace', 'Adding…'] : ['Save access', 'Saving…']
  const save = () => {
    if (!workspaceId) throw new Error('Select a workspace before granting access')
    if (access.mode === 'selected' && !access.credentialTypes.length)
      throw new Error('Select at least one integration')
    setStarted('save')
    onSave({ workspaceId, access })
  }

  return (
    <ChipModal
      open
      size='sm'
      srTitle={title}
      dismissDisabled={disabled}
      onOpenChange={(open) => !open && !disabled && onClose()}
    >
      <ChipModalHeader onClose={onClose} closeDisabled={disabled}>
        {title}
      </ChipModalHeader>
      <ChipModalBody>
        {props.mode === 'create' && (
          <ChipModalField type='custom' title='Workspace' required submitOnEnter={false}>
            {(aria) => (
              <WorkspaceSearchSelect
                organizationId={props.organizationId}
                hasGrants={props.hasGrants}
                selected={workspace}
                onSelect={setWorkspace}
                disabled={disabled}
                aria={aria}
              />
            )}
          </ChipModalField>
        )}
        <ChipModalField
          type='custom'
          title='Integrations'
          required
          submitOnEnter={false}
          hint={access.mode === 'all' ? 'Includes integrations added in the future' : undefined}
        >
          {(aria) => (
            <ChipDropdown<string>
              multiple
              options={[
                { value: ALL_INTEGRATIONS, label: 'All integrations' },
                ...credentialTypes.map((type) => ({ value: type.id, label: type.label })),
              ]}
              value={access.mode === 'all' ? [ALL_INTEGRATIONS] : access.credentialTypes}
              onChange={(values) => {
                if (access.mode !== 'all' && values.includes(ALL_INTEGRATIONS)) {
                  setAccess({ mode: 'all' })
                  return
                }
                const selected = values.filter((value) => value !== ALL_INTEGRATIONS)
                if (!selected.every(isOrganizationCredentialType))
                  throw new Error('Unknown credential type')
                setAccess({ mode: 'selected', credentialTypes: selected })
              }}
              allLabel='Select integrations'
              aria-label='Integrations'
              showAllOption={false}
              searchable
              searchPlaceholder='Search integrations…'
              disabled={disabled}
              fullWidth
              matchTriggerWidth
              align='start'
              {...aria}
            />
          )}
        </ChipModalField>
        <ChipModalError>{error}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        cancelDisabled={disabled}
        primaryAction={{
          label: saving ? savingLabel : saveLabel,
          disabled:
            disabled ||
            !workspaceId ||
            (access.mode === 'selected' && !access.credentialTypes.length),
          onClick: save,
        }}
        secondaryActions={
          props.mode === 'edit'
            ? [
                {
                  label: disabled && started === 'remove' ? 'Removing…' : 'Remove access',
                  variant: 'destructive',
                  disabled,
                  onClick: () => {
                    setStarted('remove')
                    props.onRemove()
                  },
                },
              ]
            : undefined
        }
      />
    </ChipModal>
  )
}

interface WorkspaceSearchSelectProps {
  organizationId: string
  hasGrants: boolean
  selected: Workspace | null
  onSelect: (workspace: Workspace) => void
  disabled: boolean
  aria: ChipModalFieldAria
}

/** Searches the organization's workspaces without access on the server, however many it has. */
function WorkspaceSearchSelect({
  organizationId,
  hasGrants,
  selected,
  onSelect,
  disabled,
  aria,
}: WorkspaceSearchSelectProps) {
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState(false)
  const term = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const query = useOrganizationAccountWorkspaceSearch(organizationId, term, { enabled: open })
  const waiting = search.trim() !== term || query.isPlaceholderData
  const matches = waiting || query.isRefetchError ? [] : (query.data?.workspaces ?? [])
  const options: ComboboxOption[] = matches.map((match) => ({ value: match.id, label: match.name }))
  if (selected && !matches.some((match) => match.id === selected.id))
    options.unshift({ value: selected.id, label: selected.name, hidden: true })
  return (
    <ChipCombobox
      {...aria}
      options={options}
      value={selected?.id ?? ''}
      onChange={(value) => {
        const match = matches.find((candidate) => candidate.id === value)
        if (match) onSelect(match)
      }}
      placeholder='Select workspace'
      aria-label='Workspace'
      searchable
      searchMode='server'
      searchMaxLength={ORGANIZATION_ACCOUNT_WORKSPACE_SEARCH_MAX_LENGTH}
      onSearchChange={setSearch}
      onOpenChange={setOpen}
      searchPlaceholder='Search workspaces…'
      isLoading={waiting || query.isPending}
      error={
        query.error ? getUserFacingErrorMessage(query.error, "Couldn't load workspaces") : undefined
      }
      emptyMessage={
        term
          ? 'No matching workspaces'
          : hasGrants
            ? 'Every workspace already has access'
            : 'This organization has no workspaces'
      }
      disabled={disabled}
      dropdownWidth='trigger'
      align='start'
      className='w-full'
    />
  )
}
