# Connection flows and saved credentials

Read this when the service supports anything beyond a pasted token (authorization code, client credentials, keys, cloud workload identity), when pairing a saved credential with a resource selector, or when changing auth on an existing integration.

## Keyless (workload identity) setup

API, CLI, and MCP callers set up keyless in two steps: `POST /api/v2/credentials/workload-identity/subjects`
(or `sim credentials keyless-subject <providerId> --output json`) returns the subject to trust and a
`keylessConfig`; they add its `requiredConfigFields` and create the credential with it. The provider
catalog advertises `keyless` only when the deployment can sign tokens.

## Customer-owned credentials and the credential lifecycle

Do not present customer-owned credentials as a way around a provider's approval requirements
for a shared public integration. Explain the supported account/app type in the setup docs. Keep
existing OAuth connections usable when other users depend on them, unless a migration or removal is explicitly authorized.

For client credentials, extend the existing descriptors and minter registry under
`apps/sim/lib/credentials/client-credential-accounts/`; for token credentials, use
`token-service-accounts/`. Reuse the connect modal, encrypted storage, authorized credential
operations, and execution-time token resolver. Do not collect reusable secrets on every block,
invent a credential route, or store a short-lived access token as if it were permanent.

Verify the complete lifecycle, including connect-time verification, concurrent executions on
different workers, expiry, secret rotation, and permission changes. Some providers invalidate the
previous token whenever another is minted. Those providers require shared coordination keyed by
the provider application identity, including across duplicate saved credentials; a process-local
or per-scope token cache is insufficient. A cache hit must never authenticate a wrong secret or
silently grant broader permissions. Bound token responses and retries, prevent credential-bearing
redirects, and never include provider response bodies or secrets in errors.

Use explicit permission choices when the supported operations have different access needs. Keep
region and permission selections on reconnect unless the user changes them. Verify documented
identity endpoints rather than guessing which person a client-credentials token represents.

## Pair saved credentials with block and resource selectors

`oauth-input` is the shared saved-credential picker, including for service accounts that never
redirect to OAuth. Give its basic/advanced pair one `canonicalParamId: 'oauthCredential'`, with
the correct `serviceId`, and wire tool OAuth metadata to that same service. Tokens and trusted
API origins are hidden execution inputs; the model receives a credential ID, never a secret.
Use `credentialKind: 'service-account'` when only service accounts are supported, including in
tool OAuth metadata. Use `credentialKind: 'any'` on the picker when both browser OAuth and saved
service accounts are supported; omitting it defaults the connect action to browser OAuth. Per-connection scope
choices belong in the descriptor and encrypted credential, not an all-permissions block
`requiredScopes` array that would reject read-only connections.

When a documented list endpoint makes a resource ID discoverable, pair the saved credential
with a dynamic resource selector using the `add-selector` and `validate-selector` skills:

- Declare the credential subblock and any parent resource in `dependsOn`, and give the resource
  selector and its manual advanced input the same canonical parameter.
- Register browser-safe selector metadata and a server attachment through the shared selector
  framework. Resolve the credential with the expected provider binding and use a fixed or
  credential-bound destination; selectors and execution must use the same auth/region policy.
- Exercise switching credentials, parent resources, pagination, expired tokens, denied access,
  and the advanced environment-reference path. Check that stale choices cannot survive a change
  of account. Do not fetch provider data or mint tokens in the browser.
- Keep a manual ID path when the provider cannot enumerate a resource. Do not invent an endpoint
  solely to provide a dropdown.

For an existing integration, inspect persisted workflow serialization as well as the visible
form before removing old auth fields. Establish whether existing users need a migration or
compatibility path; do not add permanent legacy branches speculatively when removal is authorized.
When compatibility is needed, prove that old values survive serialization and execution; hiding
a field is not proof. If the user authorizes a production usage check, query only the aggregate usage/auth-shape evidence
needed and keep identities, secrets, and local evidence out of commits and PRs.
