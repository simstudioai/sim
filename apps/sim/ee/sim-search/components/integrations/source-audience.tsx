'use client'

import { useState } from 'react'
import {
  ChipLink,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipSelect,
} from '@sim/emcn'
import { isOrganizationSettingsSectionAvailable } from '@/components/settings/navigation'
import type { SearchSourceAudience } from '@/lib/api/contracts/knowledge/search-integrations'
import { connectorDisplayName } from '@/lib/knowledge/connectors/search-connectors'
import type { LiveSearchProviderId } from '@/lib/knowledge/search/live-provider-catalog'
import { organizationRoutes } from '@/lib/navigation/paths'
import { accessItemKey } from '@/lib/permission-groups/access-items'
import { allowlistDenies } from '@/lib/permission-groups/capabilities'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { usePermissionGroups } from '@/ee/access-control/hooks/permission-groups'
import { serializeAccessGrants } from '@/ee/access-grants/components/search-params'

/**
 * Who can use each source, read from the organization's default permission group. `offered` is
 * false where the organization has no permission groups, so every source is open to everyone.
 */
export function useSearchSourceAudiences() {
  const { organization, viewer, settingsFeatures } = useOrganizationContext()
  const offered =
    viewer.isAdmin && isOrganizationSettingsSectionAvailable('access-control', settingsFeatures)
  const groups = usePermissionGroups(organization.id, offered)
  const defaultGroup = groups.data?.groups.find((group) => group.isDefault)
  return {
    offered,
    groups,
    hasDefaultGroup: defaultGroup !== undefined,
    audienceOf: (type: string): SearchSourceAudience =>
      allowlistDenies(defaultGroup?.config.allowedSearchSources ?? null, type)
        ? 'granted'
        : 'everyone',
  }
}

/** Where an admin sees the people and grants that give one source. */
export function searchSourceHoldersHref(
  organizationId: string,
  type: LiveSearchProviderId
): string {
  return serializeAccessGrants(organizationRoutes(organizationId).settingsSection('grants'), {
    'access-item': accessItemKey({ kind: 'search_source', id: type }),
  })
}

interface SearchSourceAudienceFieldProps {
  value: SearchSourceAudience | null
  onChange: (value: SearchSourceAudience) => void
  disabled: boolean
}

export function SearchSourceAudienceField({
  value,
  onChange,
  disabled,
}: SearchSourceAudienceFieldProps) {
  const { organization } = useOrganizationContext()
  const { groups, hasDefaultGroup } = useSearchSourceAudiences()
  return (
    <ChipModalField type='custom' title='Who can use it'>
      {groups.isLoadingError ? (
        <SettingsQueryErrorState
          error={groups.error}
          fallback='Could not load permission groups'
          isRetrying={groups.isFetching}
          onRetry={() => void groups.refetch()}
          variant='inline'
        />
      ) : (
        <div className='flex flex-col items-start gap-2'>
          <ChipSelect
            aria-label='Who can use it'
            value={value ?? ''}
            onChange={(next) => onChange(next === 'granted' ? 'granted' : 'everyone')}
            placeholder={groups.isPending ? 'Loading' : 'Choose who can use it'}
            options={[
              { value: 'everyone', label: 'Everyone' },
              {
                value: 'granted',
                label: 'Only people with a grant',
                disabled: !hasDefaultGroup,
              },
            ]}
            disabled={disabled || groups.isPending}
            align='start'
            fullWidth
            dropdownWidth='trigger'
          />
          {groups.data && !hasDefaultGroup && (
            <ChipLink href={organizationRoutes(organization.id).settingsSection('access-control')}>
              Set up a default group to limit sources
            </ChipLink>
          )}
        </div>
      )}
    </ChipModalField>
  )
}

interface SearchSourceAudienceModalProps {
  type: string
  /** The current audience, or `null` while adding the source, so the admin makes the choice. */
  audience: SearchSourceAudience | null
  pending: boolean
  error: string | undefined
  onClose: () => void
  onSave: (audience: SearchSourceAudience) => void
}

export function SearchSourceAudienceModal({
  type,
  audience,
  pending,
  error,
  onClose,
  onSave,
}: SearchSourceAudienceModalProps) {
  const [selected, setSelected] = useState(audience)
  const name = connectorDisplayName(type)
  const close = () => {
    if (!pending) onClose()
  }
  return (
    <ChipModal
      open
      dismissDisabled={pending}
      onOpenChange={(open) => {
        if (!open) close()
      }}
      srTitle={`Who can use ${name}`}
    >
      <ChipModalHeader onClose={close}>{name}</ChipModalHeader>
      <ChipModalBody>
        <SearchSourceAudienceField value={selected} onChange={setSelected} disabled={pending} />
        <ChipModalError>{error}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={close}
        primaryAction={{
          label: pending
            ? 'Saving'
            : audience === null
              ? 'Add source'
              : selected === 'granted' && audience === 'everyone'
                ? 'Continue'
                : 'Save',
          onClick: () => {
            if (selected) onSave(selected)
          },
          disabled: pending || selected === null || selected === audience,
        }}
      />
    </ChipModal>
  )
}
