import {
  activityListClass,
  ActivityRow,
  Chip,
  ChipLink,
  ChipModalDescription,
  ChipModalField,
} from '@sim/emcn'
import { ArrowRight, RefreshCw, ShieldCheck, Table } from '@sim/emcn/icons'
import { MicrosoftIcon, OktaIcon } from '@/components/icons'
import { countLabel } from '@/lib/core/utils/count-label'
import { organizationRoutes } from '@/lib/navigation/paths'
import { serializeSsoSettings } from '@/app/o/[organizationId]/settings/components/sso/search-params'
import type { useScimConnection } from '@/hooks/queries/scim'

export const IMPORT_SOURCES = {
  okta: { name: 'Okta', icon: OktaIcon },
  entra: { name: 'Microsoft Entra ID', icon: MicrosoftIcon },
  directory: { name: 'SCIM provisioning', icon: ShieldCheck },
  file: { name: 'Spreadsheet', icon: Table },
} as const

export type ImportSource = keyof typeof IMPORT_SOURCES

/** The arrow on a source row: choosing it moves on to that source's step. */
export const SOURCE_ROW_ARROW = (
  <ArrowRight aria-hidden className='size-4 shrink-0 text-[var(--text-icon)]' />
)

interface ImportSourcePickerProps {
  canProvision: boolean
  onChoose: (source: ImportSource) => void
}

export function ImportSourcePicker({ canProvision, onChoose }: ImportSourcePickerProps) {
  return (
    <>
      <ChipModalDescription>
        This one-time import updates members' job titles, departments, and reporting lines
      </ChipModalDescription>
      <ChipModalField type='custom' title='Source'>
        {() => (
          <ul className={activityListClass}>
            {(['okta', 'entra', 'directory', 'file'] as const).map((source) => {
              if (source === 'directory' && !canProvision) return null
              const { name, icon: Icon } = IMPORT_SOURCES[source]
              return (
                <ActivityRow
                  key={source}
                  leading={<Icon aria-hidden />}
                  title={name}
                  textMetadata={SOURCE_ROW_ARROW}
                  onOpen={() => onChoose(source)}
                  aria-label={name}
                />
              )
            })}
          </ul>
        )}
      </ChipModalField>
    </>
  )
}

interface ProviderFieldsProps {
  source: 'okta' | 'entra'
  domain: string
  onDomainChange: (value: string) => void
  token: string
  onTokenChange: (value: string) => void
  disabled: boolean
}

export function ProviderFields({
  source,
  domain,
  onDomainChange,
  token,
  onTokenChange,
  disabled,
}: ProviderFieldsProps) {
  const okta = source === 'okta'
  return (
    <>
      <ChipModalDescription>
        {okta
          ? 'Use an Okta API token that can read users in your organization.'
          : 'In Graph Explorer, sign in with your work or school account, grant delegated User.Read.All permission, and copy your access token. Microsoft commercial cloud is supported.'}{' '}
        Sim uses the token for this import only
      </ChipModalDescription>
      {okta && (
        <ChipModalField
          type='input'
          title='Okta domain'
          placeholder='company.okta.com'
          value={domain}
          autoComplete='off'
          disabled={disabled}
          onChange={onDomainChange}
        />
      )}
      <ChipModalField
        type='input'
        title={okta ? 'API token' : 'Access token'}
        inputType='password'
        hint={okta ? 'Without the SSWS prefix' : 'Without the Bearer prefix'}
        autoComplete='off'
        value={token}
        onChange={onTokenChange}
        disabled={disabled}
      />
      <div className='px-2'>
        <ChipLink
          href={
            okta
              ? 'https://developer.okta.com/docs/guides/create-an-api-token/main/'
              : 'https://developer.microsoft.com/en-us/graph/graph-explorer'
          }
          target='_blank'
          rel='noreferrer'
        >
          {okta ? 'Create an Okta API token' : 'Open Graph Explorer'}
        </ChipLink>
      </div>
    </>
  )
}

interface ProvisioningSourceProps {
  organizationId: string
  connection: ReturnType<typeof useScimConnection>
  canOpenSettings: boolean
}

export function ProvisioningSource({
  organizationId,
  connection,
  canOpenSettings,
}: ProvisioningSourceProps) {
  const directory = connection.data?.connection
  const active = directory?.status === 'active'
  return (
    <>
      <ChipModalDescription>
        {connection.isLoading
          ? 'Checking your provisioning connection…'
          : connection.isError
            ? "Couldn't load provisioning connection"
            : !active
              ? 'Enable SCIM provisioning and assign accounts in your provider to import their profiles'
              : directory.userCount === 0
                ? 'Assign accounts to Sim in your identity provider, then refresh'
                : `Your connection has ${countLabel(directory.userCount, 'provisioned account')}`}
      </ChipModalDescription>
      <div className='flex flex-wrap gap-1 px-2'>
        {canOpenSettings && !connection.isLoading && !connection.error && (
          <ChipLink
            href={serializeSsoSettings(organizationRoutes(organizationId).settingsSection('sso'), {
              tab: 'provisioning',
            })}
          >
            {active ? 'Manage provisioning' : 'Set up provisioning'}
          </ChipLink>
        )}
        {!connection.isLoading && !active && (
          <ChipLink
            href='https://docs.sim.ai/platform/enterprise/scim'
            target='_blank'
            rel='noreferrer'
          >
            Provisioning guide
          </ChipLink>
        )}
        {!connection.isLoading && (
          <Chip
            leftIcon={RefreshCw}
            disabled={connection.isFetching}
            onClick={() => void connection.refetch()}
          >
            {connection.isError ? 'Try again' : 'Refresh'}
          </Chip>
        )}
      </div>
    </>
  )
}
