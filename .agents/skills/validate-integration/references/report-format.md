# Report severity catalog

What belongs in each severity tier of the validation report (Step 10).

**Critical** (will cause runtime errors or incorrect behavior):
- Wrong endpoint URL or HTTP method
- Missing required params or wrong `required` flag
- Incorrect response field mapping (accessing wrong path in response)
- Missing error handling that would cause crashes
- Tool ID mismatch between tool file, registry, and block `tools.access`
- OAuth scopes missing in `lib/auth/connectors/providers.ts` that tools need
- OAuth integration `serviceId` missing from the deployment capability catalog, unless it is in
  `CREDENTIAL_CONFIGURED_OAUTH_SERVICE_IDS` (such as QuickBooks) or has service-account metadata
  with no `deploymentRequirement`
- Capability references an env field absent from the runtime env schema
- Service-account metadata disagrees with the canonical OAuth service configuration
- `tools.config.tool` returning wrong tool ID for an operation
- Type coercions in `tools.config.tool` instead of `tools.config.params`
- Proven model-visible request fields bypass the shared projection or private-provenance boundary
- Opaque model input is downloaded or sent before provenance and workspace-file checks
- A Sim-owned durable sink or internal execution handoff drops encrypted provenance or breaks
  legacy headerless/`NULL` data
- A tool substitutes secret plaintext into source, leaks private metadata, or generically sanitizes
  unrelated third-party results
- A selector resolves shared secret plaintext in the browser, lacks credential provider binding or
  destination enforcement, or returns provider payloads or protected values across the selector
  boundary

**Warning** (follows conventions incorrectly or has usability issues):
- Optional, rarely-used field not set to `mode: 'advanced'`
- Missing `wandConfig` on timestamp/complex fields
- Wrong `visibility` on params (e.g., `'hidden'` instead of `'user-or-llm'`)
- Missing `nullable: true` on `T | null` outputs (`optional: true` only for fields the response may omit)
- Opaque `type: 'json'` without property descriptions
- An ID path segment in a request URL not passed through `safeUrlPathSegment` (Step 3)
- Missing `?? null` on nullable response fields
- Block condition array missing an operation that uses that field
- Hardcoded scope arrays instead of using `getScopesForService()` / `getCanonicalScopesForProvider()`
- Missing scope description in `SCOPE_DESCRIPTIONS` within `lib/oauth/utils.ts`

**Suggestion** (minor improvements):
- Better description text
- Inconsistent naming across tools
- Missing `longDescription` or `docsLink`
- Pagination fields that could benefit from `wandConfig`
