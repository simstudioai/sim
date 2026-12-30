# Organization connected accounts

An organization has at most one account pool. Owners and admins manage it in **Organization settings → Credential Groups**, with Integrations, People, and Access tabs. The initial workspace allowlist is empty. Personal account settings show the signed-in person’s own contributions, including contributions to organizations they have not joined.

Credential Groups remains available whenever its organization feature is enabled, independently of Search. Search administrators use **Settings → Search sources**; members use **Integrations**. The live Search sources page has no credential-pool setup or People tabs. These surfaces reuse current grants without changing credential-group API access or stored workspace policies.

**Credential Groups → People → Request connections** sends manual email invitations. Each person shows one status (Invited, Requested, Expired, Email failed, Not connected, Connected, Needs reconnect, or Revoked) and has **Revoke** in their actions menu, plus, while they still lack a connection, **Send email** (nothing was emailed yet) or **Send reminder**; a revoked person has **Re-invite**, which is the ordinary invitation. On a workflow's open request, either emails that workflow's request for its integration, as a reminder only once a request email went out, and keeps it the workflow's; on anyone else it is the admin's invitation again. If no org credential group exists, the page offers **Set up Credential Groups** first. Search source creation does not replace required provider app configuration.

## Permissions

An allowed workspace grants every normally authorized manual and deployed workflow access to every active contribution in this pool. There is no per-workflow resource-policy grant and no per-person filtering for workflow execution. Keep ordinary workspace/workflow authorization and deployment authority: an allowlist entry alone cannot authorize running a workflow. Nested workflows use their actual execution workspace. A workspace move, revocation, inactive enrollment, removed provider, disabled group, or unavailable org entitlement blocks subsequent use.

Standalone Chat uses the signed-in person’s own connections. Invited contributors do not need organization membership. Redemption requires a verified Sim email matching the invitation; the enrollment is then bound permanently to that user ID. An email change cannot transfer an enrollment. People can connect any provider account they can authorize, even when its email differs from their Sim or invitation email. One person may connect several accounts of a provider from **Integrations**, identified by the provider's subject and tenant, up to five live accounts per provider. This applies to every OAuth provider; Slack accounts must belong to the organization's configured workspace. Reconnect stays bound to the account it was started from; disconnecting releases the slot, and the same identity returning restores its credential. An invitation link never adds an account beside a live one; it refreshes that account, or connects one when none is live. Managed MCP connections follow the same rules for connectors with a vendor-documented identity tool (Notion, Granola, Fireflies, Coda, HubSpot): the account is read through that tool during OAuth completion. A connection made before this is identified through its stored tokens when another account is added; if that fails it keeps working but blocks adding another until it is reconnected. Zoom, Lucid, and Databricks have no such tool and stay at one per server. OAuth callbacks require the same verified signed-in user who started authorization. Search requires current organization membership and applies document permissions using the viewer's own verified provider identities; workspace access to the shared credential pool does not grant access to other people's Search documents.

Disconnect revokes the local grant and invalidates pending invitation-based authorization. Administrators can revoke an enrollment; the person cannot restore it themselves. Removing workspace access stops future authorized calls, but cannot recall a provider request already in flight or erase data already returned to a workflow. Full-pool sharing includes public, scheduled, and webhook deployments that otherwise pass workflow authorization.

## Credential block

| Operation | Inputs | Output |
| --- | --- | --- |
| Select Credential | Workspace OAuth credential | Existing credential reference |
| List Credentials | Optional workspace provider filter | Existing reference list |
| Find Organization Account | Email and OAuth provider | The person's first connected account for that provider, otherwise an error |
| List Organization Accounts | Optional email/providers, limit/cursor | Bounded reference page |
| Find Organization MCP Connection | Email and MCP provider | The person's first connected MCP reference for that provider, otherwise an error |
| List Organization MCP Connections | Optional email/provider, limit/cursor | Bounded MCP reference page |

MCP `credentialId` identifies the person’s connection (`mcp-cg-…`) and is used to select the connection in the MCP block. `mcpServerId` identifies shared configuration and does not grant access to a person’s token. The block never returns secrets or invitation links. Org operations are hidden in ineligible workspaces; saved invalid configurations fail during execution.

Credential trigger mode supports `credential_added`, `credential_reconnected`, and `form_submitted`. Events go to opted-in, currently deployed Credential triggers in allowed workspaces. Legacy Credential Group blocks are hidden and fail with an explicit replacement instruction; they are not automatically rebound.

## Integrations

The Integrations tab lists only added integrations. **Add integration** opens a searchable catalog with the remaining ones. Required configuration is completed before adding an integration; **Configure** reopens Slack, Databricks or Hex settings directly. Integrations without required setup are added directly. Each has **Remove** in its actions menu. The header actions menu has **Re-apply app configuration**, which rewrites every integration's current app configuration after a confirmation; accounts whose app configuration changed must reconnect. Individual account connections remain in People. Connected accounts does not display indexing status, load Search sources, or open indexing setup.

- Fireflies and Granola: an admin adds the provider; Sim supplies the fixed hosted MCP endpoint and dynamic client registration. Each person completes their own OAuth authorization.
- Databricks: **Add** collects and validates the organization's tenant MCP URL and registered OAuth client before creating an enabled provider in one transaction. Cancelling leaves nothing added. Organization owners and admins create it through `POST /api/organizations/[id]/connected-accounts/mcp-providers` and read or edit settings through `GET` / `PUT /api/organizations/[id]/connected-accounts/databricks`; no workspace configuration is used. Unfinished entries from the earlier flow appear in the Add catalog until their configuration is saved. The form never reads stored client secrets, and leaving the secret blank when editing preserves it. Endpoint/client identity changes invalidate affected grants and pending attempts, requiring people to reconnect.
- Hex: **Add** and **Configure** take the workspace host (`app.hex.tech`, `eu.hex.tech`, or a single-tenant hex.tech host) and store `https://<host>/mcp` as the provider URL; settings are read and changed through `GET` / `PUT /api/organizations/[id]/connected-accounts/hex`. Moving to another host retires every member connection, because a grant belongs to one Hex deployment.
- Slack personal OAuth: the org admin supplies App ID, Slack workspace ID, client ID, and client secret, then verifies authorization. The org has one configured app/workspace. Existing workspace bots and their triggers remain separate.

Search availability and mode are managed through **Organization settings → Sources**. Member mode has no resource filters; service mode uses the configured source’s resource boundary. Live search/read adapters are registered under `lib/knowledge/live/`; they resolve only the acting member’s current grants. OAuth completion may invoke the shared dispatch helper, but live Search sources are rejected by queue and worker guards before indexing. Ordinary workspace KB sources retain ingestion behavior.

Credential Groups is an enterprise entitlement: Sim Cloud requires the routed organization's Enterprise plan, and self-hosted deployments enable it with `CREDENTIAL_GROUPS` (or `ENTERPRISE_ENABLED`). Search additionally requires `knowledge-member-access`. Owners and admins manage Search sources; existing Knowledge permission-group rules still apply. Managed MCP account connections remain available for live tool calls only and have no indexing switch. Separate API-key KB connectors for Fireflies, Granola, and Databricks do not consume these managed MCP connections.

### Feature gates

| Surface or behavior | Required for the organization |
| --- | --- |
| Credential Groups settings page | Credential Groups entitlement, independently of Search |
| Provider setup APIs, personal contributions, workspace access to the pool | Credential Groups entitlement |
| Organization Home/Assistant and chat pages, Sources, member Integrations, Search MCP settings | Credential Groups entitlement and `knowledge-member-access` |
| Organization Search MCP endpoint and organization knowledge search through internal/public APIs or trusted tools | Credential Groups entitlement and `knowledge-member-access`, checked after current authorization |

The Search gate uses the persisted knowledge base owner or the authenticated route's target organization. User, platform-admin, and workspace targeting cannot opt a different organization into Search. Disabled organizations receive `403 Search is not enabled for this organization` before index lookup or model execution; hiding navigation is not the authorization boundary. Organization Home, Search, and chat URLs open full settings in the viewer's most recent accessible workspace when Search is disabled. Default app entry uses that same destination, and Home, Integrations, chat history, and Assistant loading UI are hidden. Connected accounts settings and Workspaces remain available. Settings and source-setup URLs also enforce their gates. Ordinary workspace knowledge search keeps its existing behavior. The legacy indexed surface retains its pause controls when that backend is selected; live Sources does not expose indexing controls.

For a targeted hosted Search rollout, add the organization to `knowledge-member-access` in AppConfig's `feature-flags` document:

```json
{
  "knowledge-member-access": { "enabled": false, "orgIds": ["org-to-enable"] }
}
```

`enabled: true` enables the flag globally; it is not needed alongside an org allowlist. Off AppConfig, `KNOWLEDGE_MEMBER_ACCESS=true` is a deployment-wide switch and cannot target individual organizations. Normal membership, permission-group, and document access checks still apply.

Workspace-scoped callers resolve their owning organization's entitlement; personal workspaces cannot enable connected accounts. This entitlement is separate from the organization's workspace access allowlist, which still controls which workflows may use the pool. Normal settings no longer prefetch the legacy workspace-owned account container.

Current bounds: 100 entries per discovery page, 1,000 workspace allowlist entries, and 1,000 deployed event subscriptions per organization. Trigger event delivery is synchronous after enrollment commits; a delivery failure surfaces as an error and does not roll back the saved connection, and it is not retried. Connection request emails, by contrast, go through the outbox and are retried.

## Invitation links

Every bearer link into an enrollment is a row in `credential_group_enrollment_link` (`lib/credential-groups/links.ts`), so issuing one never invalidates another. Disconnecting an account or revoking the enrollment revokes all of its links.

| Purpose | Issued by | Lifetime |
| --- | --- | --- |
| `email` | An admin's invitation or resend, or an automatic invitation | 7 days while the enrollment is unbound; once a verified user is bound, emailed links no longer expire |
| `self` | A member enrolling themselves from Integrations | 1 hour, always |
| `connect` | The connect page's Connect button, for one account option | 1 hour, always; an expired one sends the person back to the connect page to start again |

The 0490 migration's backfill recorded every existing invitation, including self-enrollment tokens issued before links existed, as `email`, so those keep the emailed lifetime. One rule, `unexpiredLinkCondition`, decides every link's expiry, for lookups, explanations and retention alike. The hourly `cleanup-credential-group-links` cron job deletes `self` and `connect` links a day after they expire, and the workflow connection-request log after two days.

An emailed reinvitation deliberately restarts the invitation: the issuer, invited and sent times move to the new send, a workflow's request marker and reminder count are cleared, and the status returns to Invited unless the person already made progress. Earlier links stay live.

Revoking an enrollment sets its status to `revoked` and revokes all of its links; every link check refuses a `revoked` enrollment.

## Connect URL

A workflow's `connectUrl` is `/credential-groups/<publicId>/connect?provider=<id>`, plus `for=<handle>` when it was built for one person (a keyed hash of the group and their address) and `return=slack` when the workflow asked to send the person back to Slack. It carries no secret. Opening it only reads (`openCredentialGroupConnect`); its one Connect button is a same-origin POST (`startCredentialGroupConnect`) that, in one transaction, enrolls a member enrolling themselves, binds the person to the enrollment requested at their verified address, and mints a one-hour `connect` link, then goes straight to the provider. A link whose `for` names someone else says so without revealing the address and never offers self-enrollment. A person whose enrollment already holds an active account for the option is told it is already connected instead of being sent through consent again; an account that needs reconnecting is offered a Reconnect button. Opening the page is rate limited per IP; only the POST spends the person's own connect budget. The POST re-checks a self-enrolling member's membership, Integrations capability and setup inside its transaction.

An unbound enrollment is a request that waits seven days (`invitation_expires_at`); after that the connect page refuses it as expired and People shows Expired, both through `isEnrollmentRequestExpired`. A workflow asking again, a workflow reminder, and an admin's reminder or invitation renew it. A bound enrollment never expires. A connection made through a connect link completes the enrollment when the request is done: a workflow's request after its one integration, anyone else once every active option is connected.

`return=slack` is the only return destination (`ConnectReturnDestination`). It travels through the OAuth attempt and is rendered as "Return to Slack" (`slack://open`), with "You can close this tab." once the account is connected. A forged one can at most open the Slack app.

Claiming an enrollment always needs a verified email. On a deployment that cannot send a verification code (verification off, or no mail provider), the page asks the person to sign in again through Google or GitHub, whichever is configured, since those vouch for the address (`resolveEmailVerificationRoute`); with neither, it says the address can't be confirmed there.

The daily request limit counts distinct addresses per group over a rolling 24 hours; below it, asking again for an address already asked in that window is neither logged nor counted. Once it is reached every request is refused with the same error, a repeat included, so the result says nothing about what other workspaces asked.

## Rollout

OAuth attempt state is versioned (OAuth v6, managed MCP v5); an OAuth attempt lives thirty minutes and a managed MCP attempt ten. An attempt of any other version is rejected before token exchange, with an instruction to reopen the invitation and connect again; saved credentials are unaffected.

1. Apply `0328_organization_connected_accounts.sql` before deploying code that reads the new columns. It expands ownership columns and checks, adds stable enrollment identity and MCP configuration versions, and builds indexes concurrently. No grants, enrollments, or Search data are moved or deleted. Constraints are added `NOT VALID` to avoid scanning existing tables while holding the DDL lock; validate them separately after auditing existing rows.
2. Inventory existing groups and their Search dependencies before enabling the feature. The queries below read IDs/counts only. Review archived/deleted sources too because a reset must account for retained documents and cleanup work.
3. Existing org groups without the new v2 workspace policy stop with a migration-review error. Do not insert a v2 policy over legacy contributions. Resolve Search dependencies explicitly, retire the old group through an audited maintenance procedure, create a fresh org pool, and invite people to reconnect. No reset command is supplied or run by this change.
4. Confirm the target org has the Credential Groups entitlement (an active Enterprise plan on Sim Cloud), then set up providers and allow specific same-org workspaces.
5. Replace legacy workflow blocks, reconfigure credential references, and redeploy event subscribers. Verify one manual run, one deployed run, and one revocation before widening the workspace allowlist.

```sql
SELECT cg.id, cg.organization_id, cg.workspace_id,
       (SELECT count(*) FROM credential_group_enrollment e
        WHERE e.credential_group_id = cg.id) AS enrollments,
       (SELECT count(*) FROM credential c
        JOIN credential_group_enrollment e ON e.id = c.credential_group_enrollment_id
        WHERE e.credential_group_id = cg.id) AS credentials,
       (SELECT count(*) FROM knowledge_connector kc
        WHERE kc.credential_group_id = cg.id) AS search_dependencies
FROM credential_group cg
ORDER BY cg.id;

SELECT kc.id AS connector_id, kc.credential_group_id, kc.knowledge_base_id,
       kc.access_mode, kc.deleted_at
FROM knowledge_connector kc
WHERE kc.credential_group_id IS NOT NULL
ORDER BY kc.credential_group_id, kc.id;
```

The migration is rerunnable after partial completion. If a concurrent index build leaves an invalid index, the final check fails with its name; repair that index explicitly before retrying. Keep the flag off during rollback. Earlier app versions do not understand the org sharing policy or stable enrollment identity; rollback does not transfer new org grants back to workspaces.
