'use client'

import { useState } from 'react'
import {
  ActivityRow,
  Badge,
  Chip,
  ChipConfirmModal,
  ChipCopyInput,
  ChipInput,
  toast,
} from '@sim/emcn'
import { Link, ShieldCheck } from '@sim/emcn/icons'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { OrganizationDomain } from '@/lib/api/contracts/organization'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsField } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  useAddOrganizationDomain,
  useOrganizationDomains,
  useRemoveOrganizationDomain,
  useVerifyOrganizationDomain,
} from '@/ee/sso/hooks/domains'

const ADD_DOMAIN_FIELD_ID = 'sso-add-domain'

interface VerifiedDomainsSectionProps {
  organizationId: string
  active?: boolean
}

interface DnsRecordProps {
  domain: OrganizationDomain & { txtRecordValue: string }
}

/** The TXT record a pending domain's owner adds before Verify can pass. */
function DnsRecord({ domain }: DnsRecordProps) {
  return (
    <SettingsSection label={`DNS record for ${domain.domain}`}>
      <SettingsField
        label='Host / name'
        htmlFor={`${domain.id}-challenge-host`}
        hint='If your DNS provider adds your zone, leave it off this host'
      >
        <ChipCopyInput
          id={`${domain.id}-challenge-host`}
          value={domain.challengeHost}
          copyLabel='Copy host'
        />
      </SettingsField>
      <SettingsField label='Value' htmlFor={`${domain.id}-challenge-value`}>
        <ChipCopyInput
          id={`${domain.id}-challenge-value`}
          value={domain.txtRecordValue}
          copyLabel='Copy value'
        />
      </SettingsField>
    </SettingsSection>
  )
}

/**
 * Domain ownership shared by SSO and SCIM, managed in the Domains tab.
 */
export function VerifiedDomainsSection({
  organizationId,
  active = true,
}: VerifiedDomainsSectionProps) {
  const domainsQuery = useOrganizationDomains(organizationId, { enabled: active })
  const { error, isFetching, refetch } = domainsQuery
  const data = isBlockingQueryError(domainsQuery) ? undefined : domainsQuery.data
  const addDomain = useAddOrganizationDomain()
  const removeDomain = useRemoveOrganizationDomain()
  const verifyDomain = useVerifyOrganizationDomain()
  /** Each row's own check, so verifying a second domain never re-enables the first. */
  const [verifyingIds, setVerifyingIds] = useState<ReadonlySet<string>>(() => new Set())

  const [newDomain, setNewDomain] = useState('')
  const [pendingRemovalId, setPendingRemovalId] = useState<string | null>(null)
  const domains = data?.domains ?? []
  const pendingRemoval = domains.find((domain) => domain.id === pendingRemovalId) ?? null
  useSettingsUnsavedGuard({
    isDirty: newDomain.trim().length > 0,
    navigationBlocked: addDomain.isPending || removeDomain.isPending,
    onDiscard: () => setNewDomain(''),
  })

  async function handleAdd() {
    const value = newDomain.trim()
    if (!value) return
    try {
      await addDomain.mutateAsync({ orgId: organizationId, body: { domain: value } })
      setNewDomain((current) => (current.trim() === value ? '' : current))
      toast.success(`${value} added`)
    } catch (error) {
      toast.error("Couldn't add domain", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }

  async function handleVerify(domain: OrganizationDomain) {
    setVerifyingIds((current) => new Set(current).add(domain.id))
    try {
      await verifyDomain.mutateAsync({ orgId: organizationId, domainId: domain.id })
      toast.success(`${domain.domain} verified`)
    } catch (error) {
      toast.error("Couldn't verify domain", {
        description: getUserFacingErrorMessage(error, 'Check the DNS record and try again'),
      })
    } finally {
      setVerifyingIds((current) => {
        const next = new Set(current)
        next.delete(domain.id)
        return next
      })
    }
  }

  async function handleConfirmRemove() {
    if (!pendingRemoval) return
    await removeDomain.mutateAsync({ orgId: organizationId, domainId: pendingRemoval.id })
    toast.success(`${pendingRemoval.domain} removed`)
  }

  /** Single source of truth for both the Add chip and the Enter shortcut. */
  const canAddDomain = !addDomain.isPending && newDomain.trim().length > 0

  return (
    <>
      <div className='flex flex-col gap-6'>
        {error && (
          <SettingsQueryErrorState
            error={error}
            fallback="Couldn't load verified domains"
            isRetrying={isFetching}
            onRetry={() => void refetch()}
          />
        )}
        {data && (
          <>
            <SettingsList title='Verified domains' empty='No domains yet'>
              {domains.map((domain) => {
                const isVerified = domain.status === 'verified'
                const checking = verifyingIds.has(domain.id)
                return (
                  <ActivityRow
                    key={domain.id}
                    readOnly
                    leading={<Link />}
                    title={domain.domain}
                    textMetadata={
                      <Badge variant={isVerified ? 'green' : 'gray'} dot={isVerified}>
                        {isVerified ? 'Verified' : 'Pending'}
                      </Badge>
                    }
                    actions={
                      <SettingsRowActions
                        subject={domain.domain}
                        actions={[
                          deleteAction(() => setPendingRemovalId(domain.id), { label: 'Remove' }),
                          ...(!isVerified && domain.txtRecordValue
                            ? [
                                {
                                  label: checking ? 'Checking…' : 'Verify',
                                  icon: ShieldCheck,
                                  primary: true,
                                  disabled: checking,
                                  onSelect: () => void handleVerify(domain),
                                },
                              ]
                            : []),
                        ]}
                      />
                    }
                  />
                )
              })}
            </SettingsList>
            {domains.map((domain) =>
              domain.status !== 'verified' && domain.txtRecordValue ? (
                <DnsRecord
                  key={domain.id}
                  domain={{ ...domain, txtRecordValue: domain.txtRecordValue }}
                />
              ) : null
            )}
          </>
        )}

        {data && (
          <SettingsSection label='Add a domain'>
            <form
              className='flex items-center gap-2'
              onSubmit={(event) => {
                event.preventDefault()
                if (canAddDomain) void handleAdd()
              }}
            >
              <ChipInput
                id={ADD_DOMAIN_FIELD_ID}
                aria-label='Add a domain'
                value={newDomain}
                onChange={(event) => setNewDomain(event.target.value)}
                placeholder='company.com'
                className='min-w-0 flex-1'
              />
              <Chip type='submit' variant='border-shadow' disabled={!canAddDomain}>
                {addDomain.isPending ? 'Adding…' : 'Add domain'}
              </Chip>
            </form>
          </SettingsSection>
        )}
      </div>

      <ChipConfirmModal
        open={active && pendingRemoval !== null}
        onOpenChange={(open) => !open && setPendingRemovalId(null)}
        title='Remove domain'
        text={[
          'Anyone on ',
          { text: pendingRemoval?.domain ?? '', bold: true },
          ' stops signing in through SSO immediately',
        ]}
        confirm={{
          label: 'Remove',
          onClick: handleConfirmRemove,
          pendingLabel: 'Removing…',
        }}
      />
    </>
  )
}
