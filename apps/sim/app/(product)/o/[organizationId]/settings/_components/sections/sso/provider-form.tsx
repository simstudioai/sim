'use client'

import { useRef, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { Checkbox } from '@sim/emcn/checkbox'
import { Collapsible } from '@sim/emcn/collapsible'
import { Combobox } from '@sim/emcn/combobox'
import { SelectField, TextAreaField, TextField } from '@sim/emcn/field'
import { CopyField, SecretField } from '@sim/emcn/field/value-fields'
import { ToggleGroup } from '@sim/emcn/toggle-group'
import { getErrorMessage } from '@sim/utils/errors'
import { toast } from '@/lib/toast/sink'
import { SettingsSaveBar } from '@/app/(product)/_components/settings-parts/save-bar'
import { SettingsHeaderActions } from '@/app/(product)/_components/settings-parts/settings-page'
import {
  ActionRow,
  FieldStack,
  FormFieldset,
  Muted,
  SectionStack,
} from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsSection } from '@/app/(product)/_components/settings-parts/settings-section'
import { useSettingsUnsavedGuard } from '@/app/(product)/_lib/data/settings-guard'
import {
  buildSsoRegistrationBody,
  DEFAULT_SSO_FORM,
  getBaseUrl,
  hasSsoFormErrors,
  maskedClientSecret,
  OIDC_DEFAULT_MAPPING,
  readProviderConfigString,
  SAML_DEFAULT_MAPPING,
  SAML_NAMEID_FORMATS,
  SSO_TRUSTED_PROVIDERS,
  type SsoProviderForm,
  type SsoProviderView,
  ssoFormCallbackUrl,
  useConfigureSSO,
  validateSsoProviderForm,
} from '@/app/(product)/_lib/data/sso'

const PROVIDER_TYPE_OPTIONS = [
  { label: 'OIDC', value: 'oidc' },
  { label: 'SAML', value: 'saml' },
]

interface ClientSecretFieldProps {
  /** A secret is saved, so the field opens as a masked fact rather than an input. */
  hasStoredSecret: boolean
  storedHint: string | null
  isReplacing: boolean
  onReplace: () => void
  onKeepSaved: () => void
  value: string
  onChange: (value: string) => void
  error?: string
}

/**
 * A saved client secret is a fact, not an editable value: the browser never receives it, so nothing
 * here can reveal or copy it. A static masked row with an explicit Replace avoids the "will blank
 * clear it?" ambiguity an empty input invites, and keeps a stray keystroke from arming a replacement.
 */
function ClientSecretField({
  hasStoredSecret,
  storedHint,
  isReplacing,
  onReplace,
  onKeepSaved,
  value,
  onChange,
  error,
}: ClientSecretFieldProps) {
  if (hasStoredSecret && !isReplacing) {
    return (
      <>
        <TextField
          placeholder='Saved client secret'
          label='Client secret (saved)'
          value={maskedClientSecret(storedHint)}
          readOnly
          autoComplete='off'
        />
        <ActionRow>
          <Button iconLeft='I036' onClick={onReplace}>
            Replace
          </Button>
        </ActionRow>
      </>
    )
  }
  return (
    <>
      <SecretField
        label='Client secret'
        name='sso_client_key'
        placeholder='Enter Client Secret'
        autoComplete='new-password'
        error={error}
        value={value}
        onChange={onChange}
      />
      {hasStoredSecret && (
        <ActionRow>
          <Button iconLeft='I105' onClick={onKeepSaved}>
            Keep saved
          </Button>
        </ActionRow>
      )}
    </>
  )
}

interface ProviderFormProps {
  organizationId: string
  /** With `initialForm`, edits this saved provider in place under `SettingsSaveBar`. Without, creates one. */
  existingProvider?: SsoProviderView
  initialForm?: SsoProviderForm
  onSaved?: (providerId: string) => void
}

interface AddProviderProps {
  dirty: boolean
  adding: boolean
  onDiscard: () => void
  onAdd: () => void
}

/** A new provider's submit, Add provider, with its draft held by the Settings leave guard. */
function AddProvider({ dirty, adding, onDiscard, onAdd }: AddProviderProps) {
  useSettingsUnsavedGuard({ isDirty: dirty, navigationBlocked: adding, onDiscard })
  return (
    // Never disabled on validation errors: errors show only once a save is attempted.
    <Button iconLeft='I074' disabled={adding} onClick={onAdd}>
      {adding ? 'Adding…' : 'Add provider'}
    </Button>
  )
}

export function ProviderForm({
  organizationId,
  existingProvider,
  initialForm,
  onSaved,
}: ProviderFormProps) {
  const configure = useConfigureSSO()
  const formRef = useRef<HTMLFormElement>(null)
  /** Save and Add sit in the header, outside the form, so they submit it through its validation. */
  const requestSubmit = () => formRef.current?.requestSubmit()
  const isEditing = Boolean(existingProvider)
  const original = initialForm ?? DEFAULT_SSO_FORM
  const baseUrl = getBaseUrl()
  /** Held only once edited, so a saved provider's form shows what the server stored. */
  const [draft, setDraft] = useState<SsoProviderForm | null>(null)
  const form = draft ?? original
  const [showErrors, setShowErrors] = useState(false)
  const [isReplacing, setIsReplacing] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [showMapping, setShowMapping] = useState(
    Boolean(original.mapId || original.mapEmail || original.mapName)
  )
  const [providerIdQuery, setProviderIdQuery] = useState('')

  /**
   * Editing an OIDC provider always means a secret is stored: the contract requires one to register,
   * and the API returns only its sentinel. Leaving the field blank means "keep it", not "clear it".
   */
  const hasStoredSecret = existingProvider?.providerType === 'oidc'
  const storedHint = hasStoredSecret
    ? readProviderConfigString(existingProvider?.oidcConfig, 'clientSecretHint')
    : null
  const secretMode = {
    hasStoredClientSecret: hasStoredSecret,
    isReplacingClientSecret: isReplacing,
  }
  const errors = validateSsoProviderForm(form, secretMode)
  const errorFor = (field: keyof typeof errors) =>
    showErrors && errors[field].length > 0 ? errors[field].join(' ') : undefined
  const dirty = (Object.keys(form) as (keyof SsoProviderForm)[]).some(
    (key) => form[key] !== original[key]
  )

  function discard() {
    setDraft(null)
    setShowErrors(false)
    setIsReplacing(false)
  }

  function set<Key extends keyof SsoProviderForm>(key: Key, value: SsoProviderForm[Key]) {
    if (configure.isPending) return
    setDraft((current) => ({ ...(current ?? original), [key]: value }))
  }

  function changeType(providerType: SsoProviderForm['providerType']) {
    // Claim names are protocol-specific, so an override must not survive a switch.
    setDraft((current) => ({
      ...(current ?? original),
      providerType,
      mapId: '',
      mapEmail: '',
      mapName: '',
    }))
    setShowErrors(false)
  }

  async function submit() {
    if (configure.isPending) return
    setShowErrors(true)
    if (hasSsoFormErrors(errors)) {
      if (errors.scopes.length > 0) setShowAdvanced(true)
      return
    }
    try {
      await configure.mutateAsync(buildSsoRegistrationBody(form, organizationId, hasStoredSecret))
      toast.success(isEditing ? 'Identity provider updated' : 'Identity provider added')
      if (isEditing) discard()
      onSaved?.(form.providerId)
    } catch (error) {
      toast.error(getErrorMessage(error, 'Unknown error occurred'))
    }
  }

  const isSaml = form.providerType === 'saml'
  const mappingDefaults = isSaml ? SAML_DEFAULT_MAPPING : OIDC_DEFAULT_MAPPING
  const query = providerIdQuery.trim()
  const providerIdOptions = [
    ...(query && !SSO_TRUSTED_PROVIDERS.includes(query) ? [query] : []),
    ...SSO_TRUSTED_PROVIDERS.filter((id) => id.includes(query.toLowerCase())),
  ]

  return (
    <SectionStack>
      <form
        ref={formRef}
        autoComplete='off'
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <FormFieldset disabled={configure.isPending}>
          <SettingsSection title='Identity provider'>
            <FieldStack>
              <SelectField
                label='Provider type'
                options={PROVIDER_TYPE_OPTIONS}
                value={form.providerType}
                onValueChange={(value) => changeType(value as SsoProviderForm['providerType'])}
              />
              {isEditing ? (
                <CopyField label='Provider ID' value={form.providerId} />
              ) : (
                <Combobox
                  label='Provider ID (permanent)'
                  searchLabel='Select or enter a provider ID'
                  placeholder='acme-entra'
                  error={errorFor('providerId')}
                  options={providerIdOptions}
                  value={form.providerId || null}
                  selectedLabel={form.providerId || undefined}
                  onValueChange={(value) => set('providerId', value ?? '')}
                  search={{
                    query: providerIdQuery,
                    // Typed text is the value, as in legacy's editable combobox; closing the popup
                    // resets the query with another reason and keeps it.
                    onQueryChange: (next, { reason }) => {
                      setProviderIdQuery(next)
                      if (reason === 'input-change') set('providerId', next.trim())
                    },
                  }}
                />
              )}
              <TextField
                label='Issuer URL'
                type='url'
                name='sso_issuer_endpoint'
                autoComplete='off'
                placeholder='https://your-identity-provider.com'
                error={errorFor('issuerUrl')}
                value={form.issuerUrl}
                onChange={(value) => set('issuerUrl', value)}
              />
              <TextField
                label='Domain'
                name='sso_identity_domain'
                autoComplete='off'
                placeholder='company.com'
                error={errorFor('domain')}
                value={form.domain}
                onChange={(value) => set('domain', value)}
              />
              {isSaml ? (
                <>
                  <TextField
                    label='Entry point URL'
                    type='url'
                    autoComplete='off'
                    placeholder='https://idp.example.com/sso/saml'
                    error={errorFor('entryPoint')}
                    value={form.entryPoint}
                    onChange={(value) => set('entryPoint', value)}
                  />
                  <TextAreaField
                    label='Identity provider certificate'
                    placeholder={'-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----'}
                    error={errorFor('cert')}
                    value={form.cert}
                    onChange={(value) => set('cert', value)}
                  />
                </>
              ) : (
                <>
                  <TextField
                    label='Client ID'
                    name='sso_client_identifier'
                    autoComplete='off'
                    placeholder='Enter Client ID'
                    error={errorFor('clientId')}
                    value={form.clientId}
                    onChange={(value) => set('clientId', value)}
                  />
                  <ClientSecretField
                    hasStoredSecret={hasStoredSecret}
                    storedHint={storedHint}
                    isReplacing={isReplacing}
                    onReplace={() => setIsReplacing(true)}
                    onKeepSaved={() => {
                      setIsReplacing(false)
                      set('clientSecret', '')
                    }}
                    value={form.clientSecret}
                    onChange={(value) => set('clientSecret', value)}
                    error={errorFor('clientSecret')}
                  />
                </>
              )}
              <Collapsible
                label='Advanced options'
                open={showAdvanced}
                onOpenChange={setShowAdvanced}
              >
                <FieldStack>
                  {isSaml ? (
                    <>
                      <TextField
                        label='Audience (entity ID)'
                        optional
                        autoComplete='off'
                        placeholder='Enter Audience'
                        value={form.audience}
                        onChange={(value) => set('audience', value)}
                      />
                      <TextField
                        label='Callback URL override'
                        optional
                        type='url'
                        autoComplete='off'
                        placeholder={`${baseUrl}/api/auth/sso/saml2/callback/provider-id`}
                        value={form.callbackUrl}
                        onChange={(value) => set('callbackUrl', value)}
                      />
                      <Checkbox
                        label='Require signed SAML assertions'
                        checked={form.wantAssertionsSigned}
                        onCheckedChange={(checked) => set('wantAssertionsSigned', checked)}
                      />
                      <SelectField
                        label='NameID format'
                        optional
                        options={SAML_NAMEID_FORMATS}
                        value={form.identifierFormat}
                        onValueChange={(value) => set('identifierFormat', value)}
                      />
                      <TextAreaField
                        label='IdP metadata XML'
                        optional
                        placeholder='Paste IDP metadata XML here'
                        value={form.idpMetadata}
                        onChange={(value) => set('idpMetadata', value)}
                      />
                    </>
                  ) : (
                    <>
                      <TextField
                        label='Scopes'
                        autoComplete='off'
                        placeholder='openid,profile,email'
                        error={errorFor('scopes')}
                        value={form.scopes}
                        onChange={(value) => set('scopes', value)}
                      />
                      <TextField
                        label='Authorization endpoint'
                        optional
                        type='url'
                        autoComplete='off'
                        placeholder='Discovered from the issuer'
                        value={form.authorizationEndpoint}
                        onChange={(value) => set('authorizationEndpoint', value)}
                      />
                      <TextField
                        label='Token endpoint'
                        optional
                        type='url'
                        autoComplete='off'
                        placeholder='Discovered from the issuer'
                        value={form.tokenEndpoint}
                        onChange={(value) => set('tokenEndpoint', value)}
                      />
                      <TextField
                        label='JWKS endpoint'
                        optional
                        type='url'
                        autoComplete='off'
                        placeholder='Discovered from the issuer'
                        value={form.jwksEndpoint}
                        onChange={(value) => set('jwksEndpoint', value)}
                      />
                    </>
                  )}
                </FieldStack>
              </Collapsible>
              <CopyField
                label={isSaml ? 'ACS URL (reply URL)' : 'Callback URL'}
                value={ssoFormCallbackUrl(form, existingProvider, baseUrl)}
              />
              {isSaml && <CopyField label='SP entity ID' value={baseUrl} />}
              <Collapsible
                label='Attribute mapping'
                open={showMapping}
                onOpenChange={setShowMapping}
              >
                <FieldStack>
                  <TextField
                    label='Email attribute'
                    optional
                    autoComplete='off'
                    placeholder={mappingDefaults.email}
                    value={form.mapEmail}
                    onChange={(value) => set('mapEmail', value)}
                  />
                  <TextField
                    label='Name attribute'
                    optional
                    autoComplete='off'
                    placeholder={mappingDefaults.name}
                    value={form.mapName}
                    onChange={(value) => set('mapName', value)}
                  />
                  <TextField
                    label='User ID attribute (stable, unique)'
                    optional
                    autoComplete='off'
                    placeholder={mappingDefaults.id}
                    value={form.mapId}
                    onChange={(value) => set('mapId', value)}
                  />
                </FieldStack>
              </Collapsible>
            </FieldStack>
          </SettingsSection>
          <SettingsSection title='First sign-in'>
            <FieldStack>
              <ToggleGroup
                label='SSO member provisioning mode'
                options={[
                  { value: 'automatic', label: 'Automatic' },
                  { value: 'invite-only', label: 'Invite only' },
                ]}
                value={form.jitProvisioningEnabled ? 'automatic' : 'invite-only'}
                onSelect={(value) => set('jitProvisioningEnabled', value === 'automatic')}
              />
              <Muted>
                {form.jitProvisioningEnabled
                  ? 'New users join as Members and use a seat. Grant workspace access separately.'
                  : 'Invite or provision new members before they sign in. Existing members keep their access.'}{' '}
                An active SCIM connection can disable automatic membership in Provisioning rules
              </Muted>
            </FieldStack>
          </SettingsSection>
        </FormFieldset>
      </form>
      <SettingsHeaderActions>
        {isEditing ? (
          <SettingsSaveBar
            dirty={dirty}
            saving={configure.isPending}
            onSave={requestSubmit}
            onDiscard={discard}
          />
        ) : (
          <AddProvider
            dirty={dirty}
            adding={configure.isPending}
            onDiscard={discard}
            onAdd={requestSubmit}
          />
        )}
      </SettingsHeaderActions>
    </SectionStack>
  )
}
