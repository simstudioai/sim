'use client'

import { type ReactNode, useState } from 'react'
import {
  Button,
  Chip,
  ChipCombobox,
  ChipCopyInput,
  ChipDropdown,
  ChipInput,
  ChipTextarea,
  Switch,
  toast,
} from '@sim/emcn'
import { CircleCheck, Eye, EyeOff, Globe } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { isRecordLike } from '@sim/utils/object'
import { SEAT_CLASS_OPTIONS } from '@/components/permissions'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { SettingsField } from '@/components/settings/settings-field'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { toastError } from '@/lib/api/client/error-toast'
import type { SsoProviderView, SsoRegistrationBody } from '@/lib/api/contracts/auth'
import { SSO_TRUSTED_PROVIDERS } from '@/lib/auth/sso/constants'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { REDACTED_MARKER } from '@/lib/core/security/redaction'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { useConfigureSSO } from '@/ee/sso/hooks/sso'

const logger = createLogger('SSO')

/** Claim names each protocol uses out of the box; shown as input placeholders. */
const OIDC_DEFAULT_MAPPING = { id: 'sub', email: 'email', name: 'name', image: 'picture' } as const
const SAML_DEFAULT_MAPPING = {
  id: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier',
  email: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
  name: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name',
} as const

const SAML_NAMEID_FORMATS = [
  { label: 'Provider default', value: '' },
  {
    label: 'Email address',
    value: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
  },
  { label: 'Persistent', value: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent' },
  { label: 'Transient', value: 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient' },
  { label: 'Unspecified', value: 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified' },
] as const

const PROVIDER_ID_SUGGESTIONS = SSO_TRUSTED_PROVIDERS.map((id) => ({ label: id, value: id }))

const CLIENT_SECRET_FIELD_ID = 'sso-client-secret'
/** Fixed width, so the mask never leaks how long the stored secret is. */
const CLIENT_SECRET_MASK = '••••••••••••'

interface ClientSecretFieldProps {
  /** A secret is already saved, so the field opens as a masked fact rather than an input. */
  hasStoredSecret: boolean
  /** Last four characters of the saved secret, when the API judged it safe to hint. */
  storedHint: string | null
  isReplacing: boolean
  onReplace: () => void
  onCancelReplace: () => void
  value: string
  onChange: (value: string) => void
  hasError: boolean
}

/**
 * A saved client secret is a fact, not an editable value — the browser never
 * receives it. Rendering it as a static masked row with an explicit Replace
 * action avoids the "will blank clear it?" ambiguity an empty input invites, and
 * keeps a stray keystroke from arming a replacement.
 */
function ClientSecretField({
  hasStoredSecret,
  storedHint,
  isReplacing,
  onReplace,
  onCancelReplace,
  value,
  onChange,
  hasError,
}: ClientSecretFieldProps) {
  const [isRevealed, setIsRevealed] = useState(false)

  if (hasStoredSecret && !isReplacing) {
    return (
      <div className='flex items-center gap-2'>
        <ChipInput
          id={CLIENT_SECRET_FIELD_ID}
          readOnly
          value={storedHint ? `${CLIENT_SECRET_MASK}${storedHint}` : CLIENT_SECRET_MASK}
          inputClassName='cursor-default'
          className='min-w-0 flex-1'
          aria-label={
            storedHint ? `Saved client secret ending ${storedHint}` : 'Saved client secret'
          }
        />
        <Chip variant='border-shadow' onClick={onReplace}>
          Replace
        </Chip>
      </div>
    )
  }

  return (
    <div className='flex items-center gap-2'>
      <ChipInput
        id={CLIENT_SECRET_FIELD_ID}
        type='text'
        className='min-w-0 flex-1'
        value={value}
        name='sso_client_key'
        autoComplete='off'
        autoCapitalize='none'
        spellCheck={false}
        readOnly
        /** Kept from the original field: opening read-only and dropping the attribute on focus is what stops password managers autofilling here. */
        onFocus={(e) => {
          e.target.removeAttribute('readOnly')
          setIsRevealed(true)
        }}
        onBlurCapture={() => setIsRevealed(false)}
        onChange={(e) => onChange(e.target.value)}
        inputClassName={!isRevealed ? '[-webkit-text-security:disc]' : undefined}
        error={hasError}
        endAdornment={
          value ? (
            <Button
              type='button'
              variant='quiet'
              size='icon-sm'
              onClick={() => setIsRevealed((s) => !s)}
              aria-label={isRevealed ? 'Hide client secret' : 'Show client secret'}
            >
              {isRevealed ? <EyeOff className='size-3.5' /> : <Eye className='size-3.5' />}
            </Button>
          ) : undefined
        }
      />
      {/** Not "Discard" — the header owns that label for the whole edit. */}
      {hasStoredSecret && (
        <Chip variant='border-shadow' onClick={onCancelReplace}>
          Keep saved
        </Chip>
      )}
    </div>
  )
}

/** Reads a string from stored provider JSON, tolerating malformed legacy configurations. */
function readProviderConfigString(
  serialized: string | null | undefined,
  field: string
): string | null {
  if (!serialized) return null
  try {
    const config: unknown = JSON.parse(serialized)
    return isRecordLike(config) && typeof config[field] === 'string' ? config[field] : null
  } catch {
    return null
  }
}

const DEFAULT_FORM_DATA = {
  providerType: 'oidc' as 'oidc' | 'saml',
  providerId: '',
  issuerUrl: '',
  domain: '',
  clientId: '',
  clientSecret: '',
  scopes: 'openid,profile,email',
  entryPoint: '',
  cert: '',
  callbackUrl: '',
  audience: '',
  wantAssertionsSigned: true,
  idpMetadata: '',
  mapId: '',
  mapEmail: '',
  mapName: '',
  /** Set only through the API; carried so that saving the form keeps them. */
  mapImage: '',
  pkce: true,
  identifierFormat: '',
  authorizationEndpoint: '',
  tokenEndpoint: '',
  userInfoEndpoint: '',
  jwksEndpoint: '',
  jitProvisioningEnabled: true,
  jitSeatClass: 'platform' as SeatClass,
}

type SeatClass = NonNullable<SsoProviderView['jitSeatClass']>

function firstSignInText(isAutomatic: boolean, seatClass: SeatClass): string {
  if (!isAutomatic) {
    return 'Invite or provision new members before they sign in. Existing members keep access.'
  }
  return seatClass === 'search'
    ? 'New users join with Sim Search only and use no seat. SCIM rules can turn this off.'
    : 'New users join as Members and use a seat, without workspace access. SCIM rules can turn this off.'
}

type ProviderFormData = typeof DEFAULT_FORM_DATA

/**
 * The saved provider as form values, or null when its stored configuration can't be parsed.
 * Blank mapping fields mean "use the protocol default", so only a stored value that differs is
 * carried over; otherwise saving would rewrite a default as an explicit override.
 */
function providerFormData(provider: SsoProviderView): ProviderFormData | null {
  try {
    let clientId = ''
    let clientSecret = ''
    let scopes = 'openid,profile,email'
    let entryPoint = ''
    let cert = ''
    let callbackUrl = ''
    let audience = ''
    let wantAssertionsSigned = true
    let idpMetadata = ''
    let mapping: { id?: string; email?: string; name?: string; image?: string } = {}
    let pkce = true
    let identifierFormat = ''
    let authorizationEndpoint = ''
    let tokenEndpoint = ''
    let userInfoEndpoint = ''
    let jwksEndpoint = ''

    if (provider.providerType === 'oidc' && provider.oidcConfig) {
      const config = JSON.parse(provider.oidcConfig)
      clientId = config.clientId || ''
      clientSecret = config.clientSecret === REDACTED_MARKER ? '' : config.clientSecret || ''
      scopes = config.scopes?.join(',') || 'openid,profile,email'
      mapping = config.mapping ?? {}
      authorizationEndpoint = config.authorizationEndpoint || ''
      pkce = config.pkce ?? true
      tokenEndpoint = config.tokenEndpoint || ''
      userInfoEndpoint = config.userInfoEndpoint || ''
      jwksEndpoint = config.jwksEndpoint || ''
    } else if (provider.providerType === 'saml' && provider.samlConfig) {
      const config = JSON.parse(provider.samlConfig)
      entryPoint = config.entryPoint || ''
      cert = config.cert || ''
      callbackUrl = config.callbackUrl || ''
      audience = config.audience || ''
      wantAssertionsSigned = config.wantAssertionsSigned ?? true
      /** Two stored shapes: `{ metadata }` from the route, a bare string from older rows. Narrow on type, not truthiness — `{ metadata: '' }` is falsy at `.metadata` but truthy as an object, putting an object in a string field. */
      idpMetadata =
        typeof config.idpMetadata === 'string'
          ? config.idpMetadata
          : (config.idpMetadata?.metadata ?? '')
      mapping = config.mapping ?? {}
      identifierFormat = config.identifierFormat || ''
    }

    const defaults = provider.providerType === 'saml' ? SAML_DEFAULT_MAPPING : OIDC_DEFAULT_MAPPING
    const overrideOf = (value: string | undefined, fallback: string) =>
      value && value !== fallback ? value : ''

    return {
      providerType: provider.providerType ?? 'oidc',
      providerId: provider.providerId ?? '',
      issuerUrl: provider.issuer ?? '',
      domain: provider.domain ?? '',
      clientId,
      clientSecret,
      scopes,
      entryPoint,
      cert,
      callbackUrl,
      audience,
      wantAssertionsSigned,
      idpMetadata,
      mapId: overrideOf(mapping.id, defaults.id),
      mapEmail: overrideOf(mapping.email, defaults.email),
      mapName: overrideOf(mapping.name, defaults.name),
      mapImage: mapping.image ?? '',
      pkce,
      identifierFormat,
      authorizationEndpoint,
      tokenEndpoint,
      userInfoEndpoint,
      jwksEndpoint,
      jitProvisioningEnabled: provider.jitProvisioningEnabled ?? true,
      jitSeatClass: provider.jitSeatClass ?? 'platform',
    }
  } catch (err) {
    logger.error('Failed to parse provider config', { error: err })
    return null
  }
}

interface SsoProviderSettingsProps {
  organizationId: string
  existingProvider?: SsoProviderView
  active: boolean
  /** The page's view tabs, on the page itself and not on a provider's detail. */
  tabs?: ReactNode
  onOpenDomains: () => void
  /** Called with the provider id once a create or update is saved. */
  onSaved?: (providerId: string) => void
  /** Returns to the provider list; offered on the detail view and on a fresh create form. */
  onBack?: () => void
  /** Offered on the detail view; the caller owns the confirmation. */
  onDelete?: () => void
  /**
   * Offered on the detail view of a verified provider waiting beside its domain's primary; its
   * presence also shows the test sign-in link. The caller owns the confirmation.
   */
  onMakePrimary?: () => void
}

export function SsoProviderSettings({
  organizationId,
  existingProvider,
  active,
  tabs,
  onOpenDomains,
  onSaved,
  onBack,
  onDelete,
  onMakePrimary,
}: SsoProviderSettingsProps) {
  const { instanceOrganization } = useDeploymentShape()
  const configureSSOMutation = useConfigureSSO()

  /** A saved provider opens straight into its form; the parent keys this component by provider. */
  const isEditing = existingProvider !== undefined
  const [savedFormData] = useState(() =>
    existingProvider ? providerFormData(existingProvider) : DEFAULT_FORM_DATA
  )

  const [formData, setFormData] = useState(savedFormData ?? DEFAULT_FORM_DATA)
  const [originalFormData, setOriginalFormData] = useState(savedFormData ?? DEFAULT_FORM_DATA)
  const [showErrors, setShowErrors] = useState(false)

  const [isReplacingClientSecret, setIsReplacingClientSecret] = useState(false)

  /**
   * Editing an OIDC provider always means a secret is stored — the contract
   * requires one to register, and the API returns only its sentinel, never the
   * value. Leaving the field blank therefore means "keep it", not "clear it".
   */
  const hasStoredClientSecret = isEditing && existingProvider?.providerType === 'oidc'
  /** Last four characters of the saved secret, when the API judged it safe to hint. */
  const storedClientSecretHint = hasStoredClientSecret
    ? readProviderConfigString(existingProvider?.oidcConfig, 'clientSecretHint')
    : null

  const hasChanges = (Object.keys(formData) as (keyof typeof formData)[]).some(
    (k) => formData[k] !== originalFormData[k]
  )

  const awaitsOwnerApproval = existingProvider?.ownerApproved === false
  /** An owner approves a provider by saving it, so an unapproved one can be saved as it is. */
  const canSave = hasChanges || awaitsOwnerApproval

  const guard = useSettingsUnsavedGuard({
    isDirty: hasChanges,
    navigationBlocked: configureSSOMutation.isPending,
    onDiscard: () => handleDiscard(),
  })

  const validateProviderId = (value: string): string[] => {
    if (!value || !value.trim()) return ['Provider ID is required.']
    if (!/^[-a-z0-9]+$/i.test(value.trim())) return ['Use letters, numbers, and dashes only.']
    return []
  }

  const validateIssuerUrl = (value: string): string[] => {
    const out: string[] = []
    if (!value || !value.trim()) return ['Issuer URL is required.']
    try {
      const url = new URL(value.trim())
      const isLocalhost = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
      if (url.protocol !== 'https:' && !isLocalhost) {
        out.push('Issuer URL must use HTTPS.')
      }
    } catch {
      out.push('Enter a valid issuer URL, like https://your-identity-provider.com/oauth2/default')
    }
    return out
  }

  const validateDomain = (value: string): string[] => {
    const out: string[] = []
    if (!value || !value.trim()) return ['Domain is required.']
    if (/^https?:\/\//i.test(value.trim())) out.push('Leave out the protocol (https://).')
    if (!/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value.trim()))
      out.push('Enter a valid domain, like company.com')
    return out
  }

  const validateRequired = (label: string, value: string): string[] => {
    const out: string[] = []
    if (!value || !value.trim()) out.push(`${label} is required.`)
    return out
  }

  const validateAll = (data: typeof formData) => {
    const newErrors: Record<string, string[]> = {
      providerType: [],
      /** Fixed once saved, and the API accepts IDs this form would not create. */
      providerId: isEditing ? [] : validateProviderId(data.providerId),
      issuerUrl: validateIssuerUrl(data.issuerUrl),
      domain: validateDomain(data.domain),
      clientId: [],
      clientSecret: [],
      entryPoint: [],
      cert: [],
      scopes: [],
      callbackUrl: [],
      audience: [],
    }

    const providerType = data.providerType || 'oidc'

    if (providerType === 'oidc') {
      newErrors.clientId = validateRequired('Client ID', data.clientId)
      /** Skipped only while the stored secret is being kept. Once Replace is clicked the field is a real input again, so a blank or whitespace-only value has to fail rather than quietly overwrite a working secret. */
      newErrors.clientSecret =
        hasStoredClientSecret && !isReplacingClientSecret
          ? []
          : validateRequired('Client secret', data.clientSecret)
      if (!data.scopes || !data.scopes.trim()) {
        newErrors.scopes = ['Scopes are required.']
      }
    } else if (providerType === 'saml') {
      newErrors.entryPoint = validateIssuerUrl(data.entryPoint || '')
      if (!newErrors.entryPoint.length && !data.entryPoint) {
        newErrors.entryPoint = ['Entry point URL is required.']
      }
      newErrors.cert = validateRequired('Certificate', data.cert)
    }

    return newErrors
  }

  const errors = validateAll(formData)

  /** The server reads the issuer's discovery document only when a required endpoint is blank. */
  const discoversEndpoints = [
    formData.authorizationEndpoint,
    formData.tokenEndpoint,
    formData.jwksEndpoint,
  ].some((endpoint) => !endpoint.trim())

  const hasAnyErrors = (errs: Record<string, string[]>) =>
    Object.values(errs).some((l) => l.length > 0)

  const handleDiscard = () => {
    setFormData(originalFormData)
    setShowErrors(false)
    setIsReplacingClientSecret(false)
  }

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (configureSSOMutation.isPending) return

    setShowErrors(true)
    const validation = validateAll(formData)
    if (hasAnyErrors(validation)) return

    try {
      const providerType = formData.providerType || 'oidc'
      const requestBody: SsoRegistrationBody =
        providerType === 'oidc'
          ? {
              providerType: 'oidc',
              providerId: formData.providerId,
              issuer: formData.issuerUrl,
              domain: formData.domain,
              orgId: organizationId,
              jitProvisioningEnabled: formData.jitProvisioningEnabled,
              jitSeatClass: formData.jitSeatClass,
              mapping: {
                id: formData.mapId.trim() || OIDC_DEFAULT_MAPPING.id,
                email: formData.mapEmail.trim() || OIDC_DEFAULT_MAPPING.email,
                name: formData.mapName.trim() || OIDC_DEFAULT_MAPPING.name,
                image: formData.mapImage || OIDC_DEFAULT_MAPPING.image,
              },
              pkce: formData.pkce,
              clientId: formData.clientId,
              /** Blank on an edit means the admin did not retype it: send the sentinel so the server keeps the stored secret. Trimmed because a pasted secret often carries a trailing newline, and because a whitespace-only value must never be stored as the secret. */
              clientSecret:
                hasStoredClientSecret && !formData.clientSecret.trim()
                  ? REDACTED_MARKER
                  : formData.clientSecret.trim(),
              scopes: formData.scopes.split(',').map((s) => s.trim()),
              ...(formData.authorizationEndpoint.trim()
                ? { authorizationEndpoint: formData.authorizationEndpoint.trim() }
                : {}),
              ...(formData.tokenEndpoint.trim()
                ? { tokenEndpoint: formData.tokenEndpoint.trim() }
                : {}),
              ...(formData.userInfoEndpoint.trim()
                ? { userInfoEndpoint: formData.userInfoEndpoint.trim() }
                : /** Omitting it would keep the stored one; clearing every endpoint asks for discovery instead. */
                  {
                    skipUserInfoEndpoint:
                      originalFormData.userInfoEndpoint !== '' && !discoversEndpoints,
                  }),
              ...(formData.jwksEndpoint.trim()
                ? { jwksEndpoint: formData.jwksEndpoint.trim() }
                : {}),
            }
          : {
              providerType: 'saml',
              providerId: formData.providerId,
              issuer: formData.issuerUrl,
              domain: formData.domain,
              orgId: organizationId,
              jitProvisioningEnabled: formData.jitProvisioningEnabled,
              jitSeatClass: formData.jitSeatClass,
              mapping: {
                id: formData.mapId.trim() || SAML_DEFAULT_MAPPING.id,
                email: formData.mapEmail.trim() || SAML_DEFAULT_MAPPING.email,
                name: formData.mapName.trim() || SAML_DEFAULT_MAPPING.name,
                ...(formData.mapImage ? { image: formData.mapImage } : {}),
              },
              entryPoint: formData.entryPoint,
              cert: formData.cert,
              wantAssertionsSigned: formData.wantAssertionsSigned,
              ...(formData.callbackUrl ? { callbackUrl: formData.callbackUrl } : {}),
              ...(formData.audience ? { audience: formData.audience } : {}),
              ...(formData.idpMetadata ? { idpMetadata: formData.idpMetadata } : {}),
              identifierFormat: formData.identifierFormat,
            }

      await configureSSOMutation.mutateAsync(requestBody)

      logger.info('SSO provider configured', { providerId: formData.providerId })
      toast.success(isEditing ? 'Identity provider updated' : 'Identity provider added')
      onSaved?.(formData.providerId)
      /** The saved secret is never sent back, so the committed form keeps the field blank. */
      const committed = isEditing ? { ...formData, clientSecret: '' } : DEFAULT_FORM_DATA
      setFormData(committed)
      setOriginalFormData(committed)
      setShowErrors(false)
      setIsReplacingClientSecret(false)
    } catch (err) {
      toastError("Couldn't save identity provider", err)
      logger.error('Failed to configure SSO provider', { error: err })
    }
  }

  const handleInputChange = (field: keyof typeof formData, value: string | boolean) => {
    if (configureSSOMutation.isPending) return
    const next = { ...formData, [field]: value }
    /** Claim names are protocol-specific, so an override must not survive a switch. */
    if (field === 'providerType') {
      next.mapId = ''
      next.mapEmail = ''
      next.mapName = ''
      next.mapImage = ''
      setShowErrors(false)
    }

    setFormData(next)
  }

  const handleKeepSavedSecret = () => {
    setIsReplacingClientSecret(false)
    setFormData({ ...formData, clientSecret: '' })
  }

  const isSaml = formData.providerType === 'saml'
  const mappingDefaults = isSaml ? SAML_DEFAULT_MAPPING : OIDC_DEFAULT_MAPPING
  const callbackUrl =
    (isSaml && formData.callbackUrl) ||
    `${getBaseUrl()}/api/auth/${isSaml ? 'sso/saml2/callback' : 'sso/callback'}/${formData.providerId || existingProvider?.providerId || 'provider-id'}`

  const ownerActions: SettingsAction[] = [
    ...(onMakePrimary
      ? [{ label: 'Make primary', icon: CircleCheck, onSelect: onMakePrimary }]
      : []),
    ...(onDelete ? [deleteAction(onDelete)] : []),
  ]

  if (existingProvider && !savedFormData) {
    return (
      <div className='flex flex-col gap-6'>
        {active &&
          (onBack ? (
            <SettingsPanel
              back={{ onSelect: onBack }}
              title={existingProvider.providerId ?? 'Identity provider'}
              actions={ownerActions}
            />
          ) : (
            <SettingsPanel tabs={tabs} actions={ownerActions} />
          ))}
        <p role='alert' className='text-caption text-[var(--text-error)]'>
          Couldn't read this provider's saved configuration. Delete it and add it again.
        </p>
      </div>
    )
  }

  const encodedProviderId = encodeURIComponent(existingProvider?.providerId ?? '')

  const formActions: SettingsAction[] = [
    ...ownerActions,
    ...saveDiscardActions({
      dirty: canSave,
      saving: configureSSOMutation.isPending,
      /** Never disabled on validation errors: showErrors is only set by handleSubmit, so disabling Save left a greyed button and no message. */
      creating: !isEditing,
      onSave: () => void handleSubmit(),
      onDiscard: handleDiscard,
    }),
  ]

  return (
    <form onSubmit={handleSubmit} autoComplete='off' className='flex flex-col gap-6'>
      <input
        type='text'
        name='fakeusernameremembered'
        autoComplete='username'
        aria-hidden='true'
        className='pointer-events-none absolute -left-[9999px] opacity-0'
        tabIndex={-1}
        readOnly
      />
      <input
        type='password'
        name='fakepasswordremembered'
        autoComplete='current-password'
        aria-hidden='true'
        className='pointer-events-none absolute -left-[9999px] opacity-0'
        tabIndex={-1}
        readOnly
      />
      <input
        type='email'
        name='fakeemailremembered'
        autoComplete='email'
        aria-hidden='true'
        className='pointer-events-none absolute -left-[9999px] opacity-0'
        tabIndex={-1}
        readOnly
      />
      <input type='text' name='hidden' className='hidden' autoComplete='off' />

      {active &&
        (onBack ? (
          <SettingsPanel
            back={{ onSelect: () => guard.guardBack(onBack) }}
            title={existingProvider?.providerId ?? 'Add identity provider'}
            actions={formActions}
          />
        ) : (
          <SettingsPanel tabs={tabs} actions={formActions} />
        ))}

      <fieldset disabled={configureSSOMutation.isPending} className='flex min-w-0 flex-col gap-6'>
        {awaitsOwnerApproval && (
          <SettingsSection label='Owner approval'>
            <p className='text-caption text-[var(--text-muted)]'>
              {`This provider can't sign in the organization's owner until an owner approves its current settings. To approve it, an owner checks every setting, then selects Save.${isSaml ? ' IdP metadata XML, when set, overrides the entry point and certificate.' : ''}`}
            </p>
          </SettingsSection>
        )}
        <SettingsSection label='Identity provider'>
          <SettingsRow label='Provider type'>
            <div className='w-45'>
              <ChipDropdown
                aria-label='Provider type'
                align='start'
                value={formData.providerType}
                onChange={(value: string) =>
                  handleInputChange('providerType', value as 'oidc' | 'saml')
                }
                options={[
                  { label: 'OIDC', value: 'oidc' },
                  { label: 'SAML', value: 'saml' },
                ]}
                fullWidth
              />
            </div>
          </SettingsRow>

          <SettingsField
            label='Provider ID'
            htmlFor='sso-provider-id'
            hint={isEditing ? undefined : 'Unique across Sim. Cannot be changed later'}
            error={
              showErrors && errors.providerId.length > 0 ? errors.providerId.join(' ') : undefined
            }
          >
            {isEditing ? (
              <ChipCopyInput
                id='sso-provider-id'
                value={formData.providerId}
                copyLabel='Copy provider ID'
              />
            ) : (
              <ChipCombobox
                inputProps={{ id: 'sso-provider-id', 'aria-label': 'Provider ID' }}
                value={formData.providerId}
                onChange={(value: string) => handleInputChange('providerId', value)}
                options={PROVIDER_ID_SUGGESTIONS}
                placeholder='acme-entra'
                editable
              />
            )}
          </SettingsField>

          <SettingsField
            label='Issuer URL'
            htmlFor='sso-issuer'
            error={
              showErrors && errors.issuerUrl.length > 0 ? errors.issuerUrl.join(' ') : undefined
            }
          >
            <ChipInput
              id='sso-issuer'
              type='url'
              placeholder='https://your-identity-provider.com'
              value={formData.issuerUrl}
              name='sso_issuer_endpoint'
              autoComplete='off'
              autoCapitalize='none'
              spellCheck={false}
              readOnly
              onFocus={(e) => e.target.removeAttribute('readOnly')}
              onChange={(e) => handleInputChange('issuerUrl', e.target.value)}
              error={showErrors && errors.issuerUrl.length > 0}
            />
          </SettingsField>

          <SettingsField
            label='Domain'
            hint='The verified email domain your members use to sign in'
            htmlFor='sso-domain'
            error={showErrors && errors.domain.length > 0 ? errors.domain.join(' ') : undefined}
          >
            <div className='flex min-w-0 items-center gap-2'>
              <ChipInput
                id='sso-domain'
                type='text'
                placeholder='company.com'
                value={formData.domain}
                name='sso_identity_domain'
                autoComplete='off'
                autoCapitalize='none'
                spellCheck={false}
                readOnly
                onFocus={(e) => e.target.removeAttribute('readOnly')}
                onChange={(e) => handleInputChange('domain', e.target.value)}
                error={showErrors && errors.domain.length > 0}
                className='min-w-0 flex-1'
              />
              {!existingProvider && (
                <Chip variant='border-shadow' leftIcon={Globe} onClick={onOpenDomains}>
                  Manage domains
                </Chip>
              )}
            </div>
          </SettingsField>

          {formData.providerType === 'oidc' ? (
            <>
              <SettingsField
                label='Client ID'
                htmlFor='sso-client-id'
                error={
                  showErrors && errors.clientId.length > 0 ? errors.clientId.join(' ') : undefined
                }
              >
                <ChipInput
                  id='sso-client-id'
                  type='text'
                  value={formData.clientId}
                  name='sso_client_identifier'
                  autoComplete='off'
                  autoCapitalize='none'
                  spellCheck={false}
                  readOnly
                  onFocus={(e) => e.target.removeAttribute('readOnly')}
                  onChange={(e) => handleInputChange('clientId', e.target.value)}
                  error={showErrors && errors.clientId.length > 0}
                />
              </SettingsField>

              <SettingsField
                label='Client secret'
                htmlFor={CLIENT_SECRET_FIELD_ID}
                hint={
                  isReplacingClientSecret ? 'Replaces the saved secret when you save' : undefined
                }
                error={
                  showErrors && errors.clientSecret.length > 0
                    ? errors.clientSecret.join(' ')
                    : undefined
                }
              >
                <ClientSecretField
                  hasStoredSecret={hasStoredClientSecret}
                  storedHint={storedClientSecretHint}
                  isReplacing={isReplacingClientSecret}
                  onReplace={() => setIsReplacingClientSecret(true)}
                  onCancelReplace={handleKeepSavedSecret}
                  value={formData.clientSecret}
                  onChange={(next) => handleInputChange('clientSecret', next)}
                  hasError={showErrors && errors.clientSecret.length > 0}
                />
              </SettingsField>

              <SettingsField
                label='Scopes'
                htmlFor='sso-scopes'
                hint='Comma-separated'
                error={showErrors && errors.scopes.length > 0 ? errors.scopes.join(' ') : undefined}
              >
                <ChipInput
                  id='sso-scopes'
                  type='text'
                  placeholder='openid,profile,email'
                  value={formData.scopes}
                  autoComplete='off'
                  autoCapitalize='none'
                  spellCheck={false}
                  onChange={(e) => handleInputChange('scopes', e.target.value)}
                  error={showErrors && errors.scopes.length > 0}
                />
              </SettingsField>
              <SettingsField label='Authorization endpoint (optional)' htmlFor='sso-authorization'>
                <ChipInput
                  id='sso-authorization'
                  type='url'
                  placeholder='Discovered from the issuer'
                  value={formData.authorizationEndpoint}
                  autoComplete='off'
                  autoCapitalize='none'
                  spellCheck={false}
                  onChange={(e) => handleInputChange('authorizationEndpoint', e.target.value)}
                />
              </SettingsField>

              <SettingsField label='Token endpoint (optional)' htmlFor='sso-token'>
                <ChipInput
                  id='sso-token'
                  type='url'
                  placeholder='Discovered from the issuer'
                  value={formData.tokenEndpoint}
                  autoComplete='off'
                  autoCapitalize='none'
                  spellCheck={false}
                  onChange={(e) => handleInputChange('tokenEndpoint', e.target.value)}
                />
              </SettingsField>

              <SettingsField label='UserInfo endpoint (optional)' htmlFor='sso-userinfo'>
                <ChipInput
                  id='sso-userinfo'
                  type='url'
                  placeholder={
                    discoversEndpoints ? 'Discovered from the issuer' : 'Uses ID token claims'
                  }
                  value={formData.userInfoEndpoint}
                  autoComplete='off'
                  autoCapitalize='none'
                  spellCheck={false}
                  onChange={(e) => handleInputChange('userInfoEndpoint', e.target.value)}
                />
              </SettingsField>

              <SettingsField label='JWKS endpoint (optional)' htmlFor='sso-jwks'>
                <ChipInput
                  id='sso-jwks'
                  type='url'
                  placeholder='Discovered from the issuer'
                  value={formData.jwksEndpoint}
                  autoComplete='off'
                  autoCapitalize='none'
                  spellCheck={false}
                  onChange={(e) => handleInputChange('jwksEndpoint', e.target.value)}
                />
              </SettingsField>
            </>
          ) : (
            <>
              <SettingsField
                label='Entry point URL'
                htmlFor='sso-entry-point'
                error={
                  showErrors && errors.entryPoint.length > 0
                    ? errors.entryPoint.join(' ')
                    : undefined
                }
              >
                <ChipInput
                  id='sso-entry-point'
                  type='url'
                  placeholder='https://idp.example.com/sso/saml'
                  value={formData.entryPoint}
                  autoComplete='off'
                  autoCapitalize='none'
                  spellCheck={false}
                  onChange={(e) => handleInputChange('entryPoint', e.target.value)}
                  error={showErrors && errors.entryPoint.length > 0}
                />
              </SettingsField>

              <SettingsField
                label='Identity provider certificate'
                htmlFor='sso-cert'
                error={showErrors && errors.cert.length > 0 ? errors.cert.join(' ') : undefined}
              >
                <ChipTextarea
                  id='sso-cert'
                  placeholder={'-----BEGIN CERTIFICATE-----\n…\n-----END CERTIFICATE-----'}
                  value={formData.cert}
                  autoComplete='off'
                  autoCapitalize='none'
                  spellCheck={false}
                  onChange={(e) => handleInputChange('cert', e.target.value)}
                  className='min-h-20'
                  error={showErrors && errors.cert.length > 0}
                  rows={3}
                />
              </SettingsField>

              <SettingsField label='Audience entity ID (optional)' htmlFor='sso-audience'>
                <ChipInput
                  id='sso-audience'
                  type='text'
                  value={formData.audience}
                  autoComplete='off'
                  autoCapitalize='none'
                  spellCheck={false}
                  onChange={(e) => handleInputChange('audience', e.target.value)}
                />
              </SettingsField>

              <SettingsField
                label='Callback URL override (optional)'
                htmlFor='sso-callback-override'
              >
                <ChipInput
                  id='sso-callback-override'
                  type='url'
                  placeholder={`${getBaseUrl()}/api/auth/sso/saml2/callback/provider-id`}
                  value={formData.callbackUrl}
                  autoComplete='off'
                  autoCapitalize='none'
                  spellCheck={false}
                  onChange={(e) => handleInputChange('callbackUrl', e.target.value)}
                />
              </SettingsField>

              <SettingsRow
                label='Signed assertions'
                description='Reject SAML assertions the provider did not sign'
                htmlFor='sso-signed-assertions'
              >
                <Switch
                  id='sso-signed-assertions'
                  checked={formData.wantAssertionsSigned}
                  onCheckedChange={(checked) => handleInputChange('wantAssertionsSigned', checked)}
                />
              </SettingsRow>

              <SettingsRow label='NameID format'>
                <div className='w-45'>
                  <ChipDropdown
                    aria-label='NameID format'
                    align='start'
                    value={formData.identifierFormat}
                    onChange={(value: string) => handleInputChange('identifierFormat', value)}
                    options={[...SAML_NAMEID_FORMATS]}
                    placeholder='Provider default'
                    fullWidth
                    matchTriggerWidth={false}
                  />
                </div>
              </SettingsRow>

              <SettingsField label='IdP metadata XML (optional)' htmlFor='sso-metadata'>
                <ChipTextarea
                  id='sso-metadata'
                  value={formData.idpMetadata}
                  autoComplete='off'
                  autoCapitalize='none'
                  spellCheck={false}
                  onChange={(e) => handleInputChange('idpMetadata', e.target.value)}
                  className='min-h-15'
                  rows={2}
                />
              </SettingsField>
            </>
          )}

          <SettingsField
            label={isSaml ? 'ACS URL (Reply URL)' : 'Callback URL'}
            htmlFor='sso-callback-url'
          >
            <ChipCopyInput
              id='sso-callback-url'
              value={callbackUrl}
              copyLabel='Copy callback URL'
            />
          </SettingsField>

          {/** Sim publishes no SP metadata document; these are the values it would carry. */}
          {isSaml && (
            <SettingsField label='SP entity ID' htmlFor='sso-entity-id'>
              <ChipCopyInput id='sso-entity-id' value={getBaseUrl()} copyLabel='Copy entity ID' />
            </SettingsField>
          )}

          {existingProvider && existingProvider.providerType !== 'saml' && !isSaml && (
            <SettingsField
              htmlFor='sso-initiate-login-url'
              label='Initiate login URL'
              hint='Add this to your identity provider to open Sim from its app dashboard'
            >
              <ChipCopyInput
                id='sso-initiate-login-url'
                value={`${getBaseUrl()}/sso/launch/${encodedProviderId}`}
                copyLabel='Copy initiate login URL'
              />
            </SettingsField>
          )}

          {existingProvider && onMakePrimary && (
            <SettingsField
              htmlFor='sso-test-link'
              label='Test sign-in link'
              hint={`People at ${existingProvider.domain} still sign in through the primary provider. Share this link to try this one first`}
            >
              <ChipCopyInput
                id='sso-test-link'
                value={`${getBaseUrl()}/sso?provider=${encodedProviderId}`}
                copyLabel='Copy test sign-in link'
              />
            </SettingsField>
          )}

          <SettingsField label='Email attribute (optional)' htmlFor='sso-email-attribute'>
            <ChipInput
              id='sso-email-attribute'
              type='text'
              placeholder={mappingDefaults.email}
              value={formData.mapEmail}
              autoComplete='off'
              autoCapitalize='none'
              spellCheck={false}
              onChange={(e) => handleInputChange('mapEmail', e.target.value)}
            />
          </SettingsField>

          <SettingsField label='Name attribute (optional)' htmlFor='sso-name-attribute'>
            <ChipInput
              id='sso-name-attribute'
              type='text'
              placeholder={mappingDefaults.name}
              value={formData.mapName}
              autoComplete='off'
              autoCapitalize='none'
              spellCheck={false}
              onChange={(e) => handleInputChange('mapName', e.target.value)}
            />
          </SettingsField>

          <SettingsField
            label='User ID attribute (optional)'
            htmlFor='sso-id-attribute'
            hint='Must be stable and unique per user. Changing it later re-links accounts'
          >
            <ChipInput
              id='sso-id-attribute'
              type='text'
              placeholder={mappingDefaults.id}
              value={formData.mapId}
              autoComplete='off'
              autoCapitalize='none'
              spellCheck={false}
              onChange={(e) => handleInputChange('mapId', e.target.value)}
            />
          </SettingsField>
        </SettingsSection>

        <SettingsSection label='First sign-in'>
          <SettingsRow
            label='Join automatically'
            htmlFor='sso-jit-provisioning'
            description={firstSignInText(formData.jitProvisioningEnabled, formData.jitSeatClass)}
          >
            <Switch
              id='sso-jit-provisioning'
              checked={formData.jitProvisioningEnabled}
              onCheckedChange={(checked) => handleInputChange('jitProvisioningEnabled', checked)}
            />
          </SettingsRow>
          {formData.jitProvisioningEnabled && !instanceOrganization && (
            <SettingsRow label='Access for new members'>
              <div className='w-45'>
                <ChipDropdown
                  aria-label='Access for new SSO members'
                  align='start'
                  value={formData.jitSeatClass}
                  onChange={(value: string) => handleInputChange('jitSeatClass', value)}
                  options={[...SEAT_CLASS_OPTIONS]}
                  fullWidth
                />
              </div>
            </SettingsRow>
          )}
        </SettingsSection>
      </fieldset>
    </form>
  )
}
