/** The selected credential is a different kind (OAuth or service account) than the tool accepts. */
export const CREDENTIAL_TYPE_MISMATCH = 'CREDENTIAL_TYPE_MISMATCH'

/** The selected credential belongs to another provider than the tool's. */
export const CREDENTIAL_PROVIDER_MISMATCH = 'CREDENTIAL_PROVIDER_MISMATCH'

/** An organization admin's access policy keeps this workspace from the organization's accounts. */
export const ORGANIZATION_ACCOUNTS_WORKSPACE_DENIED = 'ORGANIZATION_ACCOUNTS_WORKSPACE_DENIED'

/**
 * Token refusals only the person who picked the credential, or an organization admin, can resolve.
 * Every other coded refusal (a missing or invalid managed-credential delegation, say) is Sim's own
 * context failing and stays loud.
 */
export const CALLER_FIXABLE_CREDENTIAL_REFUSALS: ReadonlySet<string> = new Set([
  CREDENTIAL_TYPE_MISMATCH,
  CREDENTIAL_PROVIDER_MISMATCH,
  ORGANIZATION_ACCOUNTS_WORKSPACE_DENIED,
])
