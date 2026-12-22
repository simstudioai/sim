'use client'

import { useRef, useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { TextField } from '@sim/emcn/field'
import { CopyField } from '@sim/emcn/field/value-fields'
import { StatusTag } from '@sim/emcn/status'
import { getErrorMessage } from '@sim/utils/errors'
import { toast } from '@/lib/toast/sink'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SettingsHeaderActions } from '@/app/(product)/_components/settings-parts/settings-page'
import { FieldStack, SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsRead } from '@/app/(product)/_components/settings-parts/settings-read'
import { SettingsSection } from '@/app/(product)/_components/settings-parts/settings-section'
import { useSettingsUnsavedGuard } from '@/app/(product)/_lib/data/settings-guard'
import {
  type OrganizationDomain,
  useAddOrganizationDomain,
  useOrganizationDomains,
  useRemoveOrganizationDomain,
  useVerifyOrganizationDomain,
} from '@/app/(product)/_lib/data/sso'

interface VerifyDomainButtonProps {
  organizationId: string
  domain: OrganizationDomain
}

/** Each pending domain checks its own DNS record, so one check never holds another's button. */
function VerifyDomainButton({ organizationId, domain }: VerifyDomainButtonProps) {
  const verifyDomain = useVerifyOrganizationDomain()

  async function verify() {
    try {
      await verifyDomain.mutateAsync({ orgId: organizationId, domainId: domain.id })
      toast.success(`${domain.domain} verified`)
    } catch (error) {
      toast.error(getErrorMessage(error, 'Verification failed — check the DNS record and retry'))
    }
  }

  return (
    <Button iconLeft='I072' disabled={verifyDomain.isPending} onClick={() => void verify()}>
      {verifyDomain.isPending ? 'Checking…' : 'Verify'}
    </Button>
  )
}

/** Domain ownership shared by SSO and SCIM. */
export function DomainsPanel({ organizationId }: { organizationId: string }) {
  const domainsQuery = useOrganizationDomains(organizationId)
  const addDomain = useAddOrganizationDomain()
  const removeDomain = useRemoveOrganizationDomain()
  const [newDomain, setNewDomain] = useState('')
  const [pendingRemovalId, setPendingRemovalId] = useState<string | null>(null)
  const domains = domainsQuery.data?.domains ?? []
  const pendingRemoval = domains.find((domain) => domain.id === pendingRemovalId) ?? null
  useSettingsUnsavedGuard({
    isDirty: newDomain.trim().length > 0,
    navigationBlocked: addDomain.isPending || removeDomain.isPending,
    onDiscard: () => setNewDomain(''),
  })
  const canAdd = !addDomain.isPending && newDomain.trim().length > 0
  /** Add domain sits in the page header, outside the form, so it submits the form. */
  const formRef = useRef<HTMLFormElement>(null)

  async function add() {
    const value = newDomain.trim()
    if (!value) return
    try {
      await addDomain.mutateAsync({ orgId: organizationId, body: { domain: value } })
      setNewDomain((current) => (current.trim() === value ? '' : current))
      toast.success(`${value} added — add the DNS record and verify`)
    } catch (failure) {
      toast.error(getErrorMessage(failure, 'Failed to add domain'))
    }
  }

  return (
    <SectionStack>
      <SettingsHeaderActions>
        <Button iconLeft='I074' disabled={!canAdd} onClick={() => formRef.current?.requestSubmit()}>
          {addDomain.isPending ? 'Adding…' : 'Add domain'}
        </Button>
      </SettingsHeaderActions>
      <SettingsRead query={domainsQuery} failureMessage='Failed to load verified domains'>
        {({ domains: list }) => {
          const awaitingRecord = list.flatMap((domain) =>
            domain.status !== 'verified' && domain.txtRecordValue
              ? [{ domain, value: domain.txtRecordValue }]
              : []
          )
          const awaitingIds = new Set(awaitingRecord.map(({ domain }) => domain.id))
          return (
            <>
              <SettingsList title='Verified domains' empty='No domains yet'>
                {list.map((domain) => {
                  const isVerified = domain.status === 'verified'
                  return (
                    <ActivityRow
                      key={domain.id}
                      density='comfortable'
                      readOnly
                      title={domain.domain}
                      detail={isVerified ? 'Ownership verified' : 'Awaiting DNS verification'}
                      actions={
                        <>
                          <StatusTag
                            live
                            label={isVerified ? 'Verified' : 'Pending'}
                            intent={isVerified ? 'success' : 'neutral'}
                          />
                          {awaitingIds.has(domain.id) && (
                            <VerifyDomainButton organizationId={organizationId} domain={domain} />
                          )}
                          <Button
                            iconLeft='I105'
                            variant='destructive'
                            onClick={() => setPendingRemovalId(domain.id)}
                          >
                            Remove
                          </Button>
                        </>
                      }
                    />
                  )
                })}
              </SettingsList>
              {awaitingRecord.map(({ domain, value }) => (
                <SettingsSection key={domain.id} title={`DNS record for ${domain.domain}`}>
                  <FieldStack>
                    <CopyField
                      label='Host / name'
                      value={domain.challengeHost}
                      hint='Some DNS providers append your zone automatically. If yours does, enter this host with the trailing zone removed.'
                    />
                    <CopyField label='Value' value={value} />
                  </FieldStack>
                </SettingsSection>
              ))}
            </>
          )
        }}
      </SettingsRead>
      <SettingsSection title='Add domain'>
        <form
          ref={formRef}
          onSubmit={(event) => {
            event.preventDefault()
            if (canAdd) void add()
          }}
        >
          <FieldStack>
            <TextField
              label='Domain'
              placeholder='acme.com'
              value={newDomain}
              onChange={setNewDomain}
            />
          </FieldStack>
        </form>
      </SettingsSection>
      <AlertDialog
        target={pendingRemoval}
        onClose={() => setPendingRemovalId(null)}
        title={`Remove ${pendingRemoval?.domain ?? 'domain'}`}
        description='SSO sign-in stops at once for anyone on this domain, because the proof is what grants your identity provider its authority. Verifying the domain again restores it'
        confirmLabel='Remove'
        pendingLabel='Removing…'
        onConfirm={async (domain) => {
          await removeDomain.mutateAsync({ orgId: organizationId, domainId: domain.id })
          toast.success(`${domain.domain} removed`)
        }}
      />
    </SectionStack>
  )
}
