import { useState } from 'react'
import { createLogger } from '@sim/logger'
import { isApiClientError } from '@/lib/api/client/errors'
import type { AtlassianProduct } from '@/lib/api/contracts/credentials'
import { type ResourceScope, resourceScopeFields } from '@/lib/core/resource-scope'
import { CLIENT_CREDENTIALS_AUTH_METHOD } from '@/lib/credentials/token-service-accounts/descriptors'
import { getServiceAccountCoverageSentence } from '@/lib/integrations/credential-display'
import { ATLASSIAN_SERVICE_ACCOUNT_PROVIDER_ID } from '@/lib/oauth'
import { useCreateScopedCredential } from '@/hooks/queries/scoped-credentials'

const logger = createLogger('AtlassianServiceAccount')

const ATLASSIAN_SERVICE_ACCOUNT_DOCS_URL =
  'https://docs.sim.ai/integrations/atlassian-service-account'

/** A site domain that does not look like `<tenant>.atlassian.net` gets a warning on the field. */
const ATLASSIAN_DOMAIN_HINT_REGEX = /^[a-z0-9-]+\.atlassian\.net$/i

/**
 * States the token's reach up front. It sits on the API token field rather than Site domain, so it
 * stays visible while the domain field shows its warning. Derived from the catalog so it cannot
 * drift as Atlassian integrations are added.
 */
const ATLASSIAN_COVERAGE_HINT =
  getServiceAccountCoverageSentence(ATLASSIAN_SERVICE_ACCOUNT_PROVIDER_ID) ?? undefined

const CONFLUENCE_TOKEN_HINT =
  'Use a service-account token with Confluence access. Required scopes are listed in the setup guide.'

/** How the service account signs in: a scoped API token, or an OAuth 2.0 credential's client credentials. */
type AtlassianAuthMethod = 'api_token' | typeof CLIENT_CREDENTIALS_AUTH_METHOD

const AUTH_METHOD_OPTIONS: readonly { value: AtlassianAuthMethod; label: string }[] = [
  { value: 'api_token', label: 'Scoped API token' },
  { value: CLIENT_CREDENTIALS_AUTH_METHOD, label: 'OAuth 2.0 credential (client credentials)' },
]

/** The Atlassian service-account route's `error.code` values, in the terms the user can act on. */
const ATLASSIAN_ERROR_MESSAGES: Record<string, string> = {
  invalid_credentials:
    "We couldn't authenticate with that API token. Double-check the token and that the service account has access to this site.",
  site_not_found:
    "We couldn't find an Atlassian site at that domain. Check the spelling — it should look like your-team.atlassian.net.",
  duplicate_display_name: 'A credential with that name already exists in this workspace.',
  atlassian_unavailable:
    "We couldn't reach Atlassian to verify these credentials. Try again in a moment.",
  provider_unavailable:
    "We couldn't reach Atlassian to verify these credentials. Try again in a moment.",
}

/** Copy that differs when the service account signs in with an OAuth 2.0 credential. */
const ATLASSIAN_CLIENT_CREDENTIAL_ERROR_MESSAGES: Record<string, string> = {
  invalid_credentials:
    "We couldn't authenticate with that client ID and secret. Check that they belong to an OAuth 2.0 credential of a service account with access to this site and product.",
}

const FALLBACK_ERROR_MESSAGE = "We couldn't add this service account. Try again in a moment."

function normalizeAtlassianDomain(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
}

function messageForAtlassianError(error: unknown, authMethod: AtlassianAuthMethod): string {
  if (!isApiClientError(error) || !error.code) return FALLBACK_ERROR_MESSAGE
  const clientMessage =
    authMethod === CLIENT_CREDENTIALS_AUTH_METHOD
      ? ATLASSIAN_CLIENT_CREDENTIAL_ERROR_MESSAGES[error.code]
      : undefined
  return clientMessage ?? ATLASSIAN_ERROR_MESSAGES[error.code] ?? FALLBACK_ERROR_MESSAGE
}

interface AtlassianServiceAccountDraft {
  authMethod: AtlassianAuthMethod
  apiToken: string
  clientId: string
  clientSecret: string
  domain: string
  displayName: string
  description: string
}

const EMPTY_DRAFT: AtlassianServiceAccountDraft = {
  authMethod: 'api_token',
  apiToken: '',
  clientId: '',
  clientSecret: '',
  domain: '',
  displayName: '',
  description: '',
}

interface UseAtlassianServiceAccountOptions {
  open: boolean
  /** The workspace or organization that owns the new credential. */
  scope: ResourceScope
  /** The product the setup was opened from, recorded on the credential and naming its token hint. */
  atlassianProduct?: AtlassianProduct
  /** A product-specific setup guide, in place of the Atlassian service-account guide. */
  setupGuideUrl?: string
  onCreated: (credentialId: string) => void
}

/**
 * Adds an Atlassian service account from a site domain and either a scoped API token or an OAuth
 * 2.0 credential's client ID and secret (`authMethod: 'client_credentials'`), which Sim exchanges
 * for short-lived tokens. The domain is normalized (scheme and trailing slashes dropped) and warned
 * about when it does not look like an Atlassian site; the server verifies the sign-in against that
 * site, and `submit` rejects with the route's `error.code` in readable terms. Each opening starts
 * from an empty draft on the API token.
 */
export function useAtlassianServiceAccount({
  open,
  scope,
  atlassianProduct,
  setupGuideUrl = ATLASSIAN_SERVICE_ACCOUNT_DOCS_URL,
  onCreated,
}: UseAtlassianServiceAccountOptions) {
  const [draft, setDraft] = useState(EMPTY_DRAFT)
  const [wasOpen, setWasOpen] = useState(open)
  const createCredential = useCreateScopedCredential()

  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setDraft(EMPTY_DRAFT)
  }

  const setField = (
    field: Exclude<keyof AtlassianServiceAccountDraft, 'authMethod'>,
    value: string
  ) => setDraft((current) => ({ ...current, [field]: value }))

  const usesClientCredentials = draft.authMethod === CLIENT_CREDENTIALS_AUTH_METHOD
  const trimmedToken = draft.apiToken.trim()
  const normalizedDomain = normalizeAtlassianDomain(draft.domain)
  const showDomainHint =
    normalizedDomain.length > 0 && !ATLASSIAN_DOMAIN_HINT_REGEX.test(normalizedDomain)
  const isPending = createCredential.isPending
  const confirmDisabled =
    (usesClientCredentials
      ? !draft.clientId.trim() || !draft.clientSecret.trim()
      : !trimmedToken) ||
    !normalizedDomain ||
    isPending

  const submit = async () => {
    if (confirmDisabled) return false
    const secretFields = usesClientCredentials
      ? {
          authMethod: CLIENT_CREDENTIALS_AUTH_METHOD,
          clientId: draft.clientId.trim(),
          clientSecret: draft.clientSecret.trim(),
          domain: normalizedDomain,
        }
      : { apiToken: trimmedToken, domain: normalizedDomain }
    try {
      const created = await createCredential.mutateAsync({
        ...resourceScopeFields(scope),
        type: 'service_account',
        providerId: ATLASSIAN_SERVICE_ACCOUNT_PROVIDER_ID,
        ...secretFields,
        atlassianProduct,
        displayName: draft.displayName.trim() || undefined,
        description: draft.description.trim() || undefined,
      })
      onCreated(created.credential.id)
      return undefined
    } catch (error) {
      logger.error('Failed to add Atlassian service account credential', error)
      throw new Error(messageForAtlassianError(error, draft.authMethod))
    }
  }

  return {
    authMethod: draft.authMethod,
    authMethodOptions: AUTH_METHOD_OPTIONS,
    setAuthMethod: (authMethod: AtlassianAuthMethod) =>
      setDraft((current) => ({ ...current, authMethod })),
    usesClientCredentials,
    apiToken: draft.apiToken,
    setApiToken: (value: string) => setField('apiToken', value),
    apiTokenHint:
      atlassianProduct === 'confluence' ? CONFLUENCE_TOKEN_HINT : ATLASSIAN_COVERAGE_HINT,
    clientId: draft.clientId,
    setClientId: (value: string) => setField('clientId', value),
    clientSecret: draft.clientSecret,
    setClientSecret: (value: string) => setField('clientSecret', value),
    domain: draft.domain,
    setDomain: (value: string) => setField('domain', value),
    domainError: showDomainHint
      ? 'Atlassian sites usually look like your-team.atlassian.net.'
      : undefined,
    displayName: draft.displayName,
    setDisplayName: (value: string) => setField('displayName', value),
    description: draft.description,
    setDescription: (value: string) => setField('description', value),
    docsUrl: setupGuideUrl,
    isPending,
    confirmDisabled,
    submit,
  }
}
