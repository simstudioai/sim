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
import { Link } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import type { OrganizationDomain } from '@/lib/api/contracts/organization'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { SettingRow } from '@/ee/components/setting-row'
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
      <SettingRow
        label='Host / name'
        description='Some DNS providers append your zone automatically. If yours does, enter this host with the trailing zone removed.'
        htmlFor={`${domain.id}-challenge-host`}
      >
        <ChipCopyInput
          id={`${domain.id}-challenge-host`}
          value={domain.challengeHost}
          copyLabel='Copy host'
        />
      </SettingRow>

      <SettingRow label='Value' htmlFor={`${domain.id}-challenge-value`}>
        <ChipCopyInput
          id={`${domain.id}-challenge-value`}
          value={domain.txtRecordValue}
          copyLabel='Copy value'
        />
      </SettingRow>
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
  const { data, isLoading, isError, error, isFetching, refetch } = useOrganizationDomains(
    organizationId,
    { enabled: active }
  )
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
      toast.success(`${value} added. Add the DNS record, then verify.`)
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to add domain'))
    }
  }

  async function handleVerify(domain: OrganizationDomain) {
    setVerifyingIds((current) => new Set(current).add(domain.id))
    try {
      await verifyDomain.mutateAsync({ orgId: organizationId, domainId: domain.id })
      toast.success(`${domain.domain} verified`)
    } catch (error) {
      toast.error(
        getErrorMessage(error, 'Verification failed. Check the DNS record and try again.')
      )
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
    try {
      await removeDomain.mutateAsync({ orgId: organizationId, domainId: pendingRemoval.id })
      setPendingRemovalId(null)
      toast.success(`${pendingRemoval.domain} removed`)
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to remove domain'))
    }
  }

  /** Single source of truth for both the Add chip and the Enter shortcut. */
  const canAddDomain = !addDomain.isPending && newDomain.trim().length > 0

  return (
    <>
      <div className='flex flex-col gap-6'>
        {isLoading ? null : data === undefined && isError ? (
          <SettingsQueryErrorState
            error={error}
            fallback='Failed to load verified domains'
            isRetrying={isFetching}
            onRetry={() => void refetch()}
            variant='inline'
          />
        ) : (
          <>
            <SettingsList title='Verified domains' empty='No domains yet'>
              {domains.map((domain) => {
                const isVerified = domain.status === 'verified'
                const checking = verifyingIds.has(domain.id)
                return (
                  <ActivityRow
                    key={domain.id}
                    readOnly
                    density='comfortable'
                    leading={<Link />}
                    title={domain.domain}
                    detail={isVerified ? 'Ownership verified' : 'Awaiting DNS verification'}
                    textMetadata={
                      <Badge variant={isVerified ? 'green' : 'gray'}>
                        {isVerified ? 'Verified' : 'Pending'}
                      </Badge>
                    }
                    actions={
                      <>
                        <Chip
                          className={DESTRUCTIVE_HOVER_CLASS}
                          aria-label={`Remove ${domain.domain}`}
                          onClick={() => setPendingRemovalId(domain.id)}
                        >
                          Remove
                        </Chip>
                        {!isVerified && domain.txtRecordValue && (
                          <Chip
                            aria-label={checking ? undefined : `Verify ${domain.domain}`}
                            onClick={() => void handleVerify(domain)}
                            disabled={checking}
                          >
                            {checking ? 'Checking…' : 'Verify'}
                          </Chip>
                        )}
                      </>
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

        <SettingsSection label='Add a domain'>
          <div className='flex flex-col gap-2'>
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
                placeholder='acme.com'
                className='min-w-0 flex-1'
              />
              <Chip type='submit' variant='primary' disabled={!canAddDomain}>
                {addDomain.isPending ? 'Adding…' : 'Add domain'}
              </Chip>
            </form>
            <p className='text-small text-[var(--text-muted)]'>
              Verify ownership with a DNS record before using a domain for SSO or provisioning.
            </p>
          </div>
        </SettingsSection>
      </div>

      <ChipConfirmModal
        open={active && pendingRemoval !== null}
        onOpenChange={(open) => !open && setPendingRemovalId(null)}
        title='Remove domain'
        text={[
          'Remove ',
          { text: pendingRemoval?.domain ?? '', bold: true },
          '? This immediately disables SSO sign-in for anyone on that domain.',
        ]}
        confirm={{
          label: 'Remove',
          onClick: handleConfirmRemove,
          pending: removeDomain.isPending,
          pendingLabel: 'Removing…',
        }}
      />
    </>
  )
}
