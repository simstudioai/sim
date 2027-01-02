import { useState } from 'react'
import {
  Chip,
  ChipLink,
  ChipModal,
  ChipModalBody,
  ChipModalDescription,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import { RefreshCw } from '@sim/emcn/icons'
import { isOrganizationSettingsSectionAvailable } from '@/components/settings/navigation'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import {
  type PeopleSyncConfig,
  peopleSyncConfigSchema,
  type PeopleSyncStatus,
} from '@/lib/api/contracts/people-sync'
import { flattenFieldErrors } from '@/lib/api/contracts/primitives'
import { organizationRoutes } from '@/lib/navigation/paths'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { serializeSsoSettings } from '@/app/o/[organizationId]/settings/components/sso/search-params'
import type { usePeopleSyncActions } from '@/hooks/queries/people-sync'
import { useScimConnection } from '@/hooks/queries/scim'

interface DirectorySyncFormProps {
  organizationId: string
  source: PeopleSyncConfig['source']
  name: string
  current: PeopleSyncStatus | null
  actions: ReturnType<typeof usePeopleSyncActions>
  onBack: () => void
  onClose: () => void
}

export function DirectorySyncForm({
  organizationId,
  source,
  name,
  current,
  actions,
  onBack,
  onClose,
}: DirectorySyncFormProps) {
  const [domain, setDomain] = useState(current?.domain ?? '')
  const [tenantId, setTenantId] = useState(current?.tenantId ?? '')
  const [clientId, setClientId] = useState(current?.clientId ?? '')
  const [secret, setSecret] = useState('')
  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<'domain' | 'token' | 'tenantId' | 'clientId' | 'clientSecret', string>>
  >({})
  const { settingsFeatures } = useOrganizationContext()
  const provisioning = useScimConnection(organizationId, source === 'scim')
  const scimReady = provisioning.isSuccess && provisioning.data.connection?.status === 'active'
  const title = current ? `Update ${name} credentials` : `Connect ${name}`
  const disabled = actions.pending
  const canSubmit =
    source === 'scim'
      ? scimReady
      : secret.trim() && (source === 'okta' ? domain.trim() : tenantId.trim() && clientId.trim())

  function connect() {
    if (disabled) return
    const config = peopleSyncConfigSchema.safeParse(
      source === 'okta'
        ? { source, domain, token: secret }
        : source === 'entra'
          ? { source, tenantId: tenantId.trim(), clientId: clientId.trim(), clientSecret: secret }
          : { source }
    )
    if (!config.success) {
      setFieldErrors(flattenFieldErrors(config.error))
      return
    }
    setFieldErrors({})
    actions.configure(config.data, onBack)
  }

  return (
    <ChipModal open onOpenChange={(open) => !open && onClose()} srTitle={title}>
      <ChipModalHeader onClose={onClose}>{title}</ChipModalHeader>
      <ChipModalBody>
        {source === 'okta' && (
          <ChipModalDescription>
            Use an Okta API token that can list users in your organization
          </ChipModalDescription>
        )}
        {source === 'entra' && (
          <ChipModalDescription>
            Register an app in Microsoft Entra and grant admin consent for the Microsoft Graph
            User.Read.All application permission. Paste the client secret's value, not its ID
          </ChipModalDescription>
        )}
        {source === 'okta' && (
          <>
            <ChipModalField
              type='input'
              title='Okta domain'
              required
              error={fieldErrors.domain}
              placeholder='company.okta.com'
              value={domain}
              onChange={setDomain}
              disabled={disabled || Boolean(current?.domain)}
              autoComplete='off'
            />
            <ChipModalField
              type='input'
              title='API token'
              required
              hint='Without the SSWS prefix'
              error={fieldErrors.token}
              inputType='password'
              value={secret}
              onChange={setSecret}
              disabled={disabled}
              autoComplete='off'
            />
            <div className='px-2'>
              <ChipLink
                href='https://developer.okta.com/docs/guides/create-an-api-token/main/'
                target='_blank'
                rel='noreferrer'
              >
                Create an Okta API token
              </ChipLink>
            </div>
          </>
        )}
        {source === 'entra' && (
          <>
            <ChipModalField
              type='input'
              title='Tenant ID'
              required
              error={fieldErrors.tenantId}
              placeholder='00000000-0000-0000-0000-000000000000'
              value={tenantId}
              onChange={setTenantId}
              disabled={disabled || Boolean(current?.tenantId)}
              autoComplete='off'
            />
            <ChipModalField
              type='input'
              title='Client ID'
              required
              error={fieldErrors.clientId}
              placeholder='00000000-0000-0000-0000-000000000000'
              value={clientId}
              onChange={setClientId}
              disabled={disabled}
              autoComplete='off'
            />
            <ChipModalField
              type='input'
              title='Client secret'
              required
              error={fieldErrors.clientSecret}
              inputType='password'
              value={secret}
              onChange={setSecret}
              disabled={disabled}
              autoComplete='off'
            />
            <div className='px-2'>
              <ChipLink
                href='https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app'
                target='_blank'
                rel='noreferrer'
              >
                Register an application
              </ChipLink>
            </div>
          </>
        )}
        {source === 'scim' && (
          <>
            <ChipModalField type='custom' title='Provisioning connection'>
              {() => (
                <div aria-live='polite'>
                  <p className='text-sm text-[var(--text-primary)]'>
                    {provisioning.isPending
                      ? 'Checking provisioning…'
                      : provisioning.isError
                        ? "Couldn't load provisioning connection"
                        : scimReady
                          ? 'Active'
                          : 'Enable provisioning first'}
                  </p>
                  {isOrganizationSettingsSectionAvailable('sso', settingsFeatures) && (
                    <ChipLink
                      href={serializeSsoSettings(
                        organizationRoutes(organizationId).settingsSection('sso'),
                        { tab: 'provisioning' }
                      )}
                    >
                      Manage provisioning
                    </ChipLink>
                  )}
                  {!provisioning.isFetching && !scimReady && (
                    <Chip leftIcon={RefreshCw} onClick={() => void provisioning.refetch()}>
                      {provisioning.isError ? 'Try again' : 'Refresh'}
                    </Chip>
                  )}
                </div>
              )}
            </ChipModalField>
          </>
        )}
        {source !== 'scim' && (
          <ChipModalDescription>Stored encrypted for scheduled syncs</ChipModalDescription>
        )}
        {disabled && (
          <ChipModalDescription>Sync keeps running if you close this window</ChipModalDescription>
        )}
        <ChipModalError>
          {actions.error &&
            getUserFacingErrorMessage(actions.error, "Couldn't save directory sync")}
        </ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onBack}
        cancelLabel='Back'
        cancelDisabled={disabled}
        primaryAction={{
          label: disabled ? 'Syncing…' : current ? 'Save and sync' : 'Connect and sync',
          disabled: Boolean(disabled || !canSubmit),
          onClick: connect,
        }}
      />
    </ChipModal>
  )
}
