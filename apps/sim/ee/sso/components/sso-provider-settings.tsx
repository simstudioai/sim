'use client'

import { useState } from 'react'
import {
  Button,
  Chip,
  ChipCombobox,
  ChipCopyInput,
  ChipInput,
  ChipSelect,
  ChipSwitch,
  ChipTextarea,
  Expandable,
  ExpandableContent,
  Label,
  Switch,
  toast,
} from '@sim/emcn'
import { ArrowLeft, ChevronDown, Eye, EyeOff } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { SEAT_CLASS_OPTIONS } from '@/components/permissions'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import type { SettingsAction } from '@/components/settings/settings-header'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import type { SsoProviderView, SsoRegistrationBody } from '@/lib/api/contracts/auth'
import { SSO_TRUSTED_PROVIDERS } from '@/lib/auth/sso/constants'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { REDACTED_MARKER } from '@/lib/core/security/redaction'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { SettingsField } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { SettingRow } from '@/ee/components/setting-row'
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
        <Chip onClick={onReplace}>Replace</Chip>
      </div>
    )
  }

  return (
    <div className='flex items-center gap-2'>
      <ChipInput
        id={CLIENT_SECRET_FIELD_ID}
        type='text'
        placeholder='Enter client secret'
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
              size='icon'
              onClick={() => setIsRevealed((s) => !s)}
              aria-label={isRevealed ? 'Hide client secret' : 'Show client secret'}
            >
              {isRevealed ? <EyeOff className='size-[14px]' /> : <Eye className='size-[14px]' />}
            </Button>
          ) : undefined
        }
      />
      {/** Not "Cancel" — the header already owns that label for discarding the
          whole edit, and these two do very different things. */}
      {hasStoredSecret && <Chip onClick={onCancelReplace}>Keep saved</Chip>}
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
    return 'Invite or provision new members before they sign in. Existing members keep their access.'
  }
  return seatClass === 'search'
    ? 'New users join as Members with Sim Search only and use no seat.'
    : 'New users join as Members and use a seat. Grant workspace access separately.'
}

interface SsoProviderSettingsProps {
  organizationId: string
  existingProvider?: SsoProviderView
  active: boolean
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
  onOpenDomains,
  onSaved,
  onBack,
  onDelete,
  onMakePrimary,
}: SsoProviderSettingsProps) {
  const existingJitProvisioningEnabled = existingProvider?.jitProvisioningEnabled ?? true
  const { instanceOrganization } = useDeploymentShape()
  const configureSSOMutation = useConfigureSSO()

  const [isEditing, setIsEditing] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [showMapping, setShowMapping] = useState(false)

  const [formData, setFormData] = useState(DEFAULT_FORM_DATA)
  const [originalFormData, setOriginalFormData] = useState(DEFAULT_FORM_DATA)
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
      out.push('Enter a valid issuer URL like https://your-identity-provider.com/oauth2/default')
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
    setIsEditing(false)
    setFormData(DEFAULT_FORM_DATA)
    setOriginalFormData(DEFAULT_FORM_DATA)
    setShowErrors(false)
    setShowAdvanced(false)
    setShowMapping(false)
    setIsReplacingClientSecret(false)
  }

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (configureSSOMutation.isPending) return

    setShowErrors(true)
    const validation = validateAll(formData)
    if (hasAnyErrors(validation)) {
      if (validation.scopes.length > 0) setShowAdvanced(true)
      return
    }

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
      setFormData(DEFAULT_FORM_DATA)
      setOriginalFormData(DEFAULT_FORM_DATA)
      setShowErrors(false)
      setIsEditing(false)
      setShowAdvanced(false)
      setIsReplacingClientSecret(false)
    } catch (err) {
      const message = getErrorMessage(err, 'Failed to save identity provider')
      toast.error(message)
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

  const handleEdit = () => {
    if (!existingProvider) return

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
      /** Blank means "use the protocol default", so only carry over a stored value that differs — otherwise editing rewrites a default as an explicit override. */
      let mapping: { id?: string; email?: string; name?: string; image?: string } = {}
      let pkce = true
      let identifierFormat = ''
      let authorizationEndpoint = ''
      let tokenEndpoint = ''
      let userInfoEndpoint = ''
      let jwksEndpoint = ''

      if (existingProvider.providerType === 'oidc' && existingProvider.oidcConfig) {
        const config = JSON.parse(existingProvider.oidcConfig)
        clientId = config.clientId || ''
        clientSecret = config.clientSecret === REDACTED_MARKER ? '' : config.clientSecret || ''
        scopes = config.scopes?.join(',') || 'openid,profile,email'
        mapping = config.mapping ?? {}
        authorizationEndpoint = config.authorizationEndpoint || ''
        pkce = config.pkce ?? true
        tokenEndpoint = config.tokenEndpoint || ''
        userInfoEndpoint = config.userInfoEndpoint || ''
        jwksEndpoint = config.jwksEndpoint || ''
      } else if (existingProvider.providerType === 'saml' && existingProvider.samlConfig) {
        const config = JSON.parse(existingProvider.samlConfig)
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

      const defaults =
        existingProvider.providerType === 'saml' ? SAML_DEFAULT_MAPPING : OIDC_DEFAULT_MAPPING
      const overrideOf = (value: string | undefined, fallback: string) =>
        value && value !== fallback ? value : ''

      const snapshot = {
        providerType: existingProvider.providerType ?? 'oidc',
        providerId: existingProvider.providerId ?? '',
        issuerUrl: existingProvider.issuer ?? '',
        domain: existingProvider.domain ?? '',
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
        jitProvisioningEnabled: existingProvider.jitProvisioningEnabled ?? true,
        jitSeatClass: existingProvider.jitSeatClass ?? 'platform',
      }
      setFormData(snapshot)
      setOriginalFormData(snapshot)
      setIsEditing(true)
      setShowErrors(false)
      /** An owner approving these settings has to see all of them. */
      setShowAdvanced(awaitsOwnerApproval)
      setIsReplacingClientSecret(false)
      setShowMapping(Boolean(snapshot.mapId || snapshot.mapEmail || snapshot.mapName))
    } catch (err) {
      logger.error('Failed to parse provider config', { error: err })
      toast.error('Failed to load provider configuration')
    }
  }

  if (existingProvider && !isEditing) {
    const detailActions: SettingsAction[] = [
      { text: 'Edit', variant: 'primary', onSelect: handleEdit },
      ...(onMakePrimary
        ? [{ text: 'Make primary', onSelect: onMakePrimary } satisfies SettingsAction]
        : []),
      ...(onDelete
        ? [{ text: 'Delete', variant: 'destructive', onSelect: onDelete } satisfies SettingsAction]
        : []),
    ]
    const isOidcProvider = (existingProvider.providerType ?? 'oidc') === 'oidc'
    const encodedProviderId = encodeURIComponent(existingProvider.providerId ?? '')
    const providerCallbackUrl =
      (existingProvider.providerType === 'saml' &&
        readProviderConfigString(existingProvider.samlConfig, 'callbackUrl')) ||
      `${getBaseUrl()}/api/auth/${existingProvider.providerType === 'saml' ? 'sso/saml2/callback' : 'sso/callback'}/${existingProvider.providerId}`

    return (
      <div className='flex flex-col gap-7'>
        {active &&
          (onBack ? (
            <SettingsPanel
              back={{ text: 'Identity providers', icon: ArrowLeft, onSelect: onBack }}
              title={existingProvider.providerId ?? 'Identity provider'}
              actions={detailActions}
            />
          ) : (
            <SettingsPanel actions={detailActions} />
          ))}

        <SettingsSection label='Identity provider'>
          <div className='flex flex-col gap-4.5'>
            <SettingsField label='Provider ID'>{existingProvider.providerId}</SettingsField>
            <SettingsField label='Provider type'>
              {(existingProvider.providerType ?? 'oidc').toUpperCase()}
            </SettingsField>
            <SettingsField label='Domain'>{existingProvider.domain}</SettingsField>
            <SettingsField label='Issuer URL' breakAll>
              {existingProvider.issuer}
            </SettingsField>

            <SettingRow
              htmlFor='sso-callback-url'
              label={
                existingProvider.providerType === 'saml' ? 'ACS URL (Reply URL)' : 'Callback URL'
              }
            >
              <ChipCopyInput
                id='sso-callback-url'
                value={providerCallbackUrl}
                copyLabel='Copy callback URL'
              />
              <p className='text-caption text-[var(--text-muted)]'>
                Add this to your identity provider.
              </p>
            </SettingRow>

            {existingProvider.providerType === 'saml' && (
              <SettingRow label='SP entity ID' htmlFor='sso-entity-id'>
                <ChipCopyInput id='sso-entity-id' value={getBaseUrl()} copyLabel='Copy entity ID' />
              </SettingRow>
            )}

            {isOidcProvider && (
              <SettingRow htmlFor='sso-initiate-login-url' label='Initiate login URL'>
                <ChipCopyInput
                  id='sso-initiate-login-url'
                  value={`${getBaseUrl()}/sso/launch/${encodedProviderId}`}
                  copyLabel='Copy initiate login URL'
                />
                <p className='text-caption text-[var(--text-muted)]'>
                  Add this to your identity provider to open Sim from its app dashboard.
                </p>
              </SettingRow>
            )}

            {onMakePrimary && (
              <SettingRow htmlFor='sso-test-link' label='Test sign-in link'>
                <ChipCopyInput
                  id='sso-test-link'
                  value={`${getBaseUrl()}/sso?provider=${encodedProviderId}`}
                  copyLabel='Copy test sign-in link'
                />
                <p className='text-caption text-[var(--text-muted)]'>
                  {`People at ${existingProvider.domain} still sign in through the primary provider. Share this link to try this one first.`}
                </p>
              </SettingRow>
            )}
          </div>
        </SettingsSection>

        {awaitsOwnerApproval && (
          <SettingsSection label='Owner approval'>
            <p className='text-caption text-[var(--text-muted)]'>
              {`This provider can't sign in the organization's owner until an owner approves its current settings. To approve it, an owner selects Edit, checks every setting, then selects Update.${isOidcProvider ? '' : ' IdP metadata XML, when set, overrides the entry point and certificate.'}`}
            </p>
          </SettingsSection>
        )}

        <SettingsSection label='First sign-in'>
          <SettingRow
            label='On first SSO sign-in'
            labelTooltip='SCIM provisioning rules can turn off automatic membership.'
          >
            <p className='text-small text-[var(--text-body)]'>
              {existingJitProvisioningEnabled ? 'Automatic' : 'Invite only'}
            </p>
            <p className='text-caption text-[var(--text-muted)]'>
              {firstSignInText(
                existingJitProvisioningEnabled,
                existingProvider?.jitSeatClass ?? 'platform'
              )}
            </p>
          </SettingRow>
        </SettingsSection>
      </div>
    )
  }

  const formActions: SettingsAction[] = [
    ...(isEditing && !canSave
      ? [
          {
            text: 'Cancel',
            onSelect: handleDiscard,
            disabled: configureSSOMutation.isPending,
          } satisfies SettingsAction,
        ]
      : []),
    ...saveDiscardActions({
      dirty: canSave,
      saving: configureSSOMutation.isPending,
      /** Never disabled on validation errors: showErrors is only set by handleSubmit, so disabling Save left a greyed button and no message. */
      saveLabel: isEditing ? 'Update' : 'Save',
      savingLabel: isEditing ? 'Updating...' : 'Saving...',
      onSave: () => void handleSubmit(),
      onDiscard: handleDiscard,
    }),
  ]

  return (
    <>
      <form onSubmit={handleSubmit} autoComplete='off' className='flex flex-col gap-7'>
        <input
          type='text'
          name='fakeusernameremembered'
          autoComplete='username'
          className='pointer-events-none absolute -left-[9999px] opacity-0'
          tabIndex={-1}
          readOnly
        />
        <input
          type='password'
          name='fakepasswordremembered'
          autoComplete='current-password'
          className='pointer-events-none absolute -left-[9999px] opacity-0'
          tabIndex={-1}
          readOnly
        />
        <input
          type='email'
          name='fakeemailremembered'
          autoComplete='email'
          className='pointer-events-none absolute -left-[9999px] opacity-0'
          tabIndex={-1}
          readOnly
        />
        <input type='text' name='hidden' className='hidden' autoComplete='off' />

        {active &&
          (onBack ? (
            <SettingsPanel
              back={{
                text: 'Identity providers',
                icon: ArrowLeft,
                onSelect: () => guard.guardBack(onBack),
              }}
              title={existingProvider?.providerId ?? 'New identity provider'}
              actions={formActions}
            />
          ) : (
            <SettingsPanel actions={formActions} />
          ))}

        <fieldset disabled={configureSSOMutation.isPending} className='flex min-w-0 flex-col gap-7'>
          {!existingProvider && (
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <p className='text-caption text-[var(--text-muted)]'>
                Use a verified email domain for this connection.
              </p>
              <Chip onClick={onOpenDomains}>Manage domains</Chip>
            </div>
          )}

          <SettingsSection label='Identity provider'>
            <div className='flex flex-col gap-4.5'>
              <SettingRow
                label='Provider type'
                labelTooltip='Choose the protocol configured in your identity provider.'
              >
                <ChipSelect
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
                  placeholder='Select provider type'
                />
              </SettingRow>

              <SettingRow
                label='Provider ID'
                htmlFor='sso-provider-id'
                error={
                  showErrors && errors.providerId.length > 0
                    ? errors.providerId.join(' ')
                    : undefined
                }
              >
                {isEditing ? (
                  <>
                    <ChipCopyInput
                      id='sso-provider-id'
                      value={formData.providerId}
                      copyLabel='Copy provider ID'
                    />
                    <p className='text-caption text-[var(--text-muted)]'>
                      Cannot be changed after saving.
                    </p>
                  </>
                ) : (
                  <>
                    <ChipCombobox
                      inputProps={{ id: 'sso-provider-id', 'aria-label': 'Provider ID' }}
                      value={formData.providerId}
                      onChange={(value: string) => handleInputChange('providerId', value)}
                      options={PROVIDER_ID_SUGGESTIONS}
                      placeholder='Select or enter a provider ID'
                      editable
                    />
                    <p className='text-caption text-[var(--text-muted)]'>
                      Unique across Sim, e.g. acme-entra. Cannot be changed later.
                    </p>
                  </>
                )}
              </SettingRow>

              <SettingRow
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
              </SettingRow>

              <SettingRow
                label='Domain'
                labelTooltip='The verified email domain your members use to sign in.'
                htmlFor='sso-domain'
                error={showErrors && errors.domain.length > 0 ? errors.domain.join(' ') : undefined}
              >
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
                />
              </SettingRow>

              {formData.providerType === 'oidc' ? (
                <>
                  <SettingRow
                    label='Client ID'
                    htmlFor='sso-client-id'
                    error={
                      showErrors && errors.clientId.length > 0
                        ? errors.clientId.join(' ')
                        : undefined
                    }
                  >
                    <ChipInput
                      id='sso-client-id'
                      type='text'
                      placeholder='Enter client ID'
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
                  </SettingRow>

                  <SettingRow
                    label='Client secret'
                    htmlFor={CLIENT_SECRET_FIELD_ID}
                    description={
                      isReplacingClientSecret
                        ? 'Replaces the saved secret when you save.'
                        : undefined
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
                  </SettingRow>

                  <div className='flex flex-col gap-2'>
                    <Chip
                      onClick={() => setShowAdvanced((value) => !value)}
                      rightIcon={ChevronDown}
                      aria-expanded={showAdvanced}
                      aria-controls='sso-advanced'
                      className='w-fit'
                    >
                      Advanced options
                    </Chip>

                    <Expandable expanded={showAdvanced}>
                      <ExpandableContent id='sso-advanced'>
                        <div className='flex flex-col gap-4.5 pt-2'>
                          <SettingRow
                            label='Scopes'
                            htmlFor='sso-scopes'
                            error={
                              showErrors && errors.scopes.length > 0
                                ? errors.scopes.join(' ')
                                : undefined
                            }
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
                            <p className='text-caption text-[var(--text-muted)]'>
                              Comma-separated.
                            </p>
                          </SettingRow>
                          <SettingRow
                            label='Authorization endpoint'
                            htmlFor='sso-authorization'
                            optional
                          >
                            <ChipInput
                              id='sso-authorization'
                              type='url'
                              placeholder='Discovered from the issuer'
                              value={formData.authorizationEndpoint}
                              autoComplete='off'
                              autoCapitalize='none'
                              spellCheck={false}
                              onChange={(e) =>
                                handleInputChange('authorizationEndpoint', e.target.value)
                              }
                            />
                          </SettingRow>

                          <SettingRow label='Token endpoint' htmlFor='sso-token' optional>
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
                          </SettingRow>

                          <SettingRow label='UserInfo endpoint' htmlFor='sso-userinfo' optional>
                            <ChipInput
                              id='sso-userinfo'
                              type='url'
                              placeholder={
                                discoversEndpoints
                                  ? 'Discovered from the issuer'
                                  : 'Uses ID token claims'
                              }
                              value={formData.userInfoEndpoint}
                              autoComplete='off'
                              autoCapitalize='none'
                              spellCheck={false}
                              onChange={(e) =>
                                handleInputChange('userInfoEndpoint', e.target.value)
                              }
                            />
                          </SettingRow>

                          <SettingRow label='JWKS endpoint' htmlFor='sso-jwks' optional>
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
                          </SettingRow>
                        </div>
                      </ExpandableContent>
                    </Expandable>
                  </div>
                </>
              ) : (
                <>
                  <SettingRow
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
                  </SettingRow>

                  <SettingRow
                    label='Identity provider certificate'
                    htmlFor='sso-cert'
                    error={showErrors && errors.cert.length > 0 ? errors.cert.join(' ') : undefined}
                  >
                    <ChipTextarea
                      id='sso-cert'
                      placeholder={'-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----'}
                      value={formData.cert}
                      autoComplete='off'
                      autoCapitalize='none'
                      spellCheck={false}
                      onChange={(e) => handleInputChange('cert', e.target.value)}
                      className='min-h-20'
                      error={showErrors && errors.cert.length > 0}
                      rows={3}
                    />
                  </SettingRow>

                  <div className='flex flex-col gap-2'>
                    <Chip
                      onClick={() => setShowAdvanced((value) => !value)}
                      rightIcon={ChevronDown}
                      aria-expanded={showAdvanced}
                      aria-controls='sso-advanced'
                      className='w-fit'
                    >
                      Advanced options
                    </Chip>

                    <Expandable expanded={showAdvanced}>
                      <ExpandableContent id='sso-advanced'>
                        <div className='flex flex-col gap-4.5 pt-2'>
                          <SettingRow label='Audience (entity ID)' htmlFor='sso-audience' optional>
                            <ChipInput
                              id='sso-audience'
                              type='text'
                              placeholder='Enter audience'
                              value={formData.audience}
                              autoComplete='off'
                              autoCapitalize='none'
                              spellCheck={false}
                              onChange={(e) => handleInputChange('audience', e.target.value)}
                            />
                          </SettingRow>

                          <SettingRow
                            label='Callback URL override'
                            htmlFor='sso-callback-override'
                            optional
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
                          </SettingRow>

                          <div className='flex items-center justify-between gap-4'>
                            <Label htmlFor='sso-signed-assertions'>
                              Require signed SAML assertions
                            </Label>
                            <Switch
                              id='sso-signed-assertions'
                              checked={formData.wantAssertionsSigned}
                              onCheckedChange={(checked) =>
                                handleInputChange('wantAssertionsSigned', checked)
                              }
                            />
                          </div>

                          <SettingRow label='NameID format' optional>
                            <ChipSelect
                              aria-label='NameID format'
                              align='start'
                              value={formData.identifierFormat}
                              onChange={(value: string) =>
                                handleInputChange('identifierFormat', value)
                              }
                              options={[...SAML_NAMEID_FORMATS]}
                              placeholder='Provider default'
                            />
                          </SettingRow>

                          <SettingRow label='IdP metadata XML' htmlFor='sso-metadata' optional>
                            <ChipTextarea
                              id='sso-metadata'
                              placeholder='Paste IdP metadata XML'
                              value={formData.idpMetadata}
                              autoComplete='off'
                              autoCapitalize='none'
                              spellCheck={false}
                              onChange={(e) => handleInputChange('idpMetadata', e.target.value)}
                              className='min-h-15'
                              rows={2}
                            />
                          </SettingRow>
                        </div>
                      </ExpandableContent>
                    </Expandable>
                  </div>
                </>
              )}

              <SettingRow
                label={isSaml ? 'ACS URL (Reply URL)' : 'Callback URL'}
                htmlFor='sso-callback-url'
              >
                <ChipCopyInput
                  id='sso-callback-url'
                  value={callbackUrl}
                  copyLabel='Copy callback URL'
                />
                <p className='text-caption text-[var(--text-muted)]'>
                  Add this to your identity provider.
                </p>
              </SettingRow>

              {/** Sim publishes no SP metadata document; these are the values it would carry. */}
              {isSaml && (
                <SettingRow label='SP entity ID' htmlFor='sso-entity-id'>
                  <ChipCopyInput
                    id='sso-entity-id'
                    value={getBaseUrl()}
                    copyLabel='Copy entity ID'
                  />
                </SettingRow>
              )}

              <div className='flex flex-col gap-2'>
                <Chip
                  onClick={() => setShowMapping((value) => !value)}
                  rightIcon={ChevronDown}
                  aria-expanded={showMapping}
                  aria-controls='sso-mapping'
                  className='w-fit'
                >
                  Attribute mapping
                </Chip>

                <Expandable expanded={showMapping}>
                  <ExpandableContent id='sso-mapping'>
                    <div className='flex flex-col gap-4.5 pt-2'>
                      <SettingRow label='Email attribute' htmlFor='sso-email-attribute' optional>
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
                      </SettingRow>

                      <SettingRow label='Name attribute' htmlFor='sso-name-attribute' optional>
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
                      </SettingRow>

                      <SettingRow label='User ID attribute' htmlFor='sso-id-attribute' optional>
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
                        <p className='text-caption text-[var(--text-muted)]'>
                          Must be stable and unique per user. Changing it later re-links accounts.
                        </p>
                      </SettingRow>
                    </div>
                  </ExpandableContent>
                </Expandable>
              </div>
            </div>
          </SettingsSection>

          <SettingsSection label='First sign-in'>
            <SettingRow
              label='On first SSO sign-in'
              labelTooltip='SCIM provisioning rules can turn off automatic membership.'
            >
              <ChipSwitch
                value={formData.jitProvisioningEnabled ? 'automatic' : 'invite-only'}
                onChange={(value) =>
                  handleInputChange('jitProvisioningEnabled', value === 'automatic')
                }
                aria-label='SSO member provisioning mode'
                options={[
                  { value: 'automatic', label: 'Automatic' },
                  { value: 'invite-only', label: 'Invite only' },
                ]}
              />
              <p className='text-caption text-[var(--text-muted)]'>
                {firstSignInText(formData.jitProvisioningEnabled, formData.jitSeatClass)}
              </p>
            </SettingRow>
            {formData.jitProvisioningEnabled && !instanceOrganization && (
              <SettingRow label='Access for new members'>
                <ChipSwitch
                  value={formData.jitSeatClass}
                  onChange={(value) => handleInputChange('jitSeatClass', value)}
                  aria-label='Access for new SSO members'
                  options={SEAT_CLASS_OPTIONS}
                />
              </SettingRow>
            )}
          </SettingsSection>
        </fieldset>
      </form>
    </>
  )
}
