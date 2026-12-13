# SCIM integration verification

The local integration harness sends real HTTP requests to a running Next.js app
and inspects the resulting PostgreSQL records and Redis rate-limit buckets. It does not mock route handlers,
authentication, application operations, or persistence. Okta and Microsoft Entra
request shapes are emulated; this is not certification against either provider's
provisioning service.

## Requirements

- Bun and the repository dependencies installed.
- A running local app configured for hosted Enterprise SCIM with billing enabled, using a dedicated local
  PostgreSQL database with all migrations applied (including `0325`), and a
  local Redis (required by the app; it holds the rate-limit buckets).
  Enable People on the app with `PEOPLE=true` to exercise SCIM profile imports.
  For `next dev`, set `NEXT_PUBLIC_FORCE_HOSTED=true` and `BILLING_ENABLED=true`.
- The app's local `BETTER_AUTH_SECRET`, at least 32 characters long.
- An app URL using HTTP on `localhost`, `127.0.0.1`, or `::1`. The database must
  also use a loopback host, and its name must include `test` or `scim`. Redis
  must use a loopback host too.

The harness creates two isolated synthetic organizations, owner accounts, active
Enterprise subscriptions, workspaces, verified `.test` domains, and signed owner
sessions. It obtains bearer tokens through the real administration API. Database
setup also supplies scenarios unavailable through the SCIM API, such as manual
suspension, pre-existing workspace access, and credential expiry.
The rate-limit scenario exhausts only its own connection's Redis bucket and
verifies that overlapping credentials share it while another tenant remains
unaffected.

Use a disposable database. The harness deletes only its generated fixtures in a
`finally` block. If the process is forcibly terminated, discard the disposable
database or remove the organizations and users whose generated domain starts
with `scim-e2e-`. Existing organizations are not used by the suite.

## Run

From `apps/sim`, set these values for the local app and database, then run:

```sh
export SCIM_E2E_BASE_URL=http://localhost:3000
export SCIM_E2E_DATABASE_URL='postgresql://<local-user>:<local-password>@127.0.0.1:<port>/<test-database>'
export SCIM_E2E_REDIS_URL=redis://127.0.0.1:6379
export SCIM_E2E_AUTH_SECRET='<the-local-app-BETTER_AUTH_SECRET>'
export SCIM_E2E_REPORT_PATH=/tmp/sim-scim-e2e-report.json
bun run test:scim:e2e
```

Set `PEOPLE_E2E_SCREENSHOT_DIR` to run the signed-in People import flow in Chromium and save its screenshots. Install Chromium with `bunx --no-install playwright install chromium` when using that option.

The first four variables are required; the report path is optional. The app and
the harness must use the same database, Redis, and authentication secret. The report
contains check names, outcomes, timing, and HTTP request count; it excludes
bearer credentials, session cookies, and secrets. A failed check exits nonzero
after cleanup. Request redirects are rejected and each request has a 60-second
timeout.

## Coverage

- Discovery, session-authenticated configuration, credential hashing, tenant
  isolation, bearer authentication, content type, and malformed JSON errors.
- Hosted Enterprise entitlement loss rejects both session-authenticated administration
  and an existing bearer token; restoring the subscription restores both paths.
- User and group creation, reads, replacement, PATCH, deletion, conflict errors,
  stable pagination, count-only queries, and group/member attribute projection.
- Case-insensitive user lookup, external IDs, secondary/work/primary email
  filters, account email drift, and filters reflecting manual suspension.
- Entra-shaped complex name and extension PATCH, case-insensitive core-qualified
  password fields, atomic failure, and partial complex attribute selection.
- Okta display-name updates with an echoed stale formatted name, actual account
  name drift repair, stable retries, optional display-name removal, and group
  member labels falling back to the formatted name.
- Group membership idempotency and membership-only replacement timestamps.
- Workspace, organization-role, and permission-group mappings, reconciliation,
  drift repair, withdrawal, and preservation of pre-existing manual workspace access.
- Automatic group renames through PATCH and PUT, including a destination already
  mapped manually; the old policy is withdrawn immediately.
- Mapping status when overlapping workspace policies prevent assignment, followed
  by conflict recovery and reconciliation.
- A concurrent membership-lock change while a group removal waits on the
  organization lock; withdrawal uses the committed setting.
- Concurrent name-matching changes while POST, PUT, and PATCH wait on the
  organization lock; mapping uses the committed setting in both toggle directions.
- Managed-membership enforcement through the actual batch invitation and
  workspace permission APIs, including successful edits to unmanaged members.
- Session revocation on deactivation and permanent OAuth grant revocation on
  directory deletion, including an actual OAuth API request after deletion.
- Membership retention, directory
  reactivation, manual suspension protection, owner protection, and account
  relinking after deletion and rehire.
- Credential scopes, overlapping rotation, the active credential limit,
  connection rate limits and retry headers, revocation, connection
  disable/re-enable, expiry, and activity records.

## Continuous integration and PostgreSQL regressions

The `e2e (scim)` job in `.github/workflows/checks.yml`
provisions its own database through `db:migrate`, starts a local Next.js app
with hosted Enterprise configuration, and runs the HTTP suite above. The production
app's public URL uses `scim-e2e.sim.ai`, mapped to loopback on that runner; the
tests and internal API requests still connect to `127.0.0.1`. Production ignores
`NEXT_PUBLIC_FORCE_HOSTED`, so setting that flag alone cannot provide hosted coverage.
It has its
own database because the hosted app runs background usage replay against it.
Readiness is bounded to 600 seconds for either production or local development
startup; the server is stopped when the step exits. A failure prints the server log
tail and uploads the credential-free scenario report, an allowlist of HTTP
status log lines, and the local app's server log. The CI app uses only fixture
secrets.

The focused PostgreSQL suite is part of the integration layer and reads the same
`TEST_DATABASE_URL` as every other integration suite:

```sh
TEST_DATABASE_URL="$SCIM_E2E_DATABASE_URL" \
  bun run --cwd apps/sim test --mode integration ee/scim/lib/managed-membership.integration.ts
```

Integration mode refuses to start without that variable. The suites execute
real Drizzle queries against the provisioned schema, covering the invitation
lookup, aliases (including quoted identifiers), unmanaged and foreign-tenant
accounts, disabled and unlocked connections, and the permission guard inside a
transaction. Hosted billing flags are configured for the test; subscription
and entitlement reads use real PostgreSQL with the transaction tripwire enabled.
The suite checks an active Enterprise subscription, an ended one, and a real
billing query failure that must propagate instead of releasing directory locks.
The `integration` jobs, which run every `*.integration.ts` against
both `db:push` and `db:migrate`, also run `lib/auth/sso/application/admit-sso-user.integration.ts`,
which verifies that SCIM's `disableJit` setting blocks fresh SSO membership,
preserves existing membership, and permits JIT when disabled. These checks run
the admission operation and Enterprise entitlement reads through PostgreSQL.

The real PostgreSQL/Redis suite
`lib/mothership/request/application/removal-stops-runs-*.integration.ts` verifies
that deactivation writes durable Stops for admitted Chat runs, including concurrent
interactive and headless admission. Reactivation cannot revive those runs or a
headless run admitted during suspension. An existing account first provisioned
inactive is stopped, and a rolled-back suspension emits no durable or delivered Stop.

## Verification dates and limits

The October 28, 2026 audit exercised the current app using the local HTTP harness,
real PostgreSQL/Redis integration suites, and the browser UI with synthetic data.
It did not connect to a live provider tenant. The live-provider results below are
from September 2026 and describe that run, not certification of every later change.

## Live Okta verification

The private **SCIM 2.0 Test App (Header Auth)** has also been exercised through
the Okta Admin Console against an isolated test organization over HTTPS. The
walkthrough and redacted screenshots are in the
[Okta provisioning guide](../../../docs/content/docs/platform/enterprise/scim/okta.mdx).
The run verified credential testing, user assignment and creation, profile
updates, deactivation and reactivation of the same account, group push, workspace
grant and withdrawal, group rename, readdition, repeated push, reconciliation,
token rotation, and downstream group deletion. Resulting names, memberships,
and grants were checked in PostgreSQL as well as the admin interfaces.

This used synthetic users and a seeded verified test domain. It did not exercise
real DNS ownership verification or an end-user SSO login. It is a provider
interoperability check, not OIN certification.

## Live Microsoft Entra verification

A non-gallery enterprise application has been exercised through the Azure
portal against an isolated Sim organization over HTTPS. The
[Microsoft Entra guide](../../../docs/content/docs/platform/enterprise/scim/entra.mdx)
includes the connection, scope, and on-demand screens with private details
redacted.

The run verified connection testing with a raw secret token, direct user
assignment and creation with default mappings (including a minimal profile with
no Mail or structured name attributes), structured-name and display-name
updates, display-name precedence, repeated provisioning without duplicate
accounts, unassignment deactivation, reactivation of the same account, scheduled
directory account disablement, reconciliation, and overlapping token rotation.
Re-enabling the directory account and provisioning it on demand restored the same
Sim account. Entra continued to match the provisioned user after the old token was
revoked; the old token returned 401 and the replacement returned 200. PostgreSQL
checks confirmed stable SCIM and account IDs, retained membership on deactivation,
and no implicit workspace grants.

The tenant used Entra ID Free. Live group provisioning and group access changes
remain unverified because group assignment requires Premium. Directory account
deletion still requires a scheduled-cycle check. App unassignment was tested
separately through on-demand provisioning. Synthetic users and a seeded verified
domain were used, so this does not verify real DNS ownership, end-user SSO, or
Microsoft gallery certification.

## Provider verification checklist

Before claiming a provider integration has been validated, use an actual Okta
or Microsoft Entra tenant to run its connection test and provisioning job against
an externally reachable test deployment. Verify assignment, profile updates,
group pushes, unassignment, reactivation, and token rotation in the provider's
logs. The local suite does not exercise provider scheduling/retries, provider
portal configuration, real SSO redirects, production rate-limit infrastructure,
or billing-provider webhooks.

Focused unit tests remain useful for malformed payload variants and policy
branches that do not belong in a local HTTP scenario:

```sh
bun run --cwd apps/sim test ee/scim lib/api/server/routes/scim-route.test.ts
```

The SCIM suite exercises directory sync through its authenticated cron and admin routes. Set the same `CRON_SECRET` on the test runner and app.
