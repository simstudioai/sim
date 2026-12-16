# Permission access requests

Members request access from locked features or the block picker and track their requests in **Settings → Requests** on both workspace and organization surfaces. **My requests** shows the current scope's history, including the member's credit-limit requests, and **Browse access** lists additional requestable access. Organization administrators also have **Review requests** for the organization-wide queue. Saved requester links and authenticated email links resolve to settings; the standalone entry remains available outside the organization Search rollout. Requests are independent of the Enterprise permission-group settings because the same queue handles increases to an administrator-set member credit cap.

## Deployment

1. Apply migration `0349_permission_access_requests.sql` before deploying the application changes.
2. Each organization starts with requests enabled. An explicit organization opt-out pauses creation and approval while retaining discovery. History, cancellation, and decline remain available.
3. The existing outbox worker delivers notifications. Email links open authenticated review/history; email never applies a change.

## Policy and lifecycle

- Permission groups choose **Allowed**, **Can request**, or **Unavailable** per item in the existing editor. Access fields retain their existing meaning; the optional `deniedAccessRequests` list stores canonical target keys for restricted items that cannot be requested. Missing lists default to empty, preserving existing groups. No database migration is needed for this field.
- Unavailable parents also block descendant requests. Changing a parent preserves its children’s saved choices, and approvals never mutate request eligibility metadata. Existing requests remain in history and can be cancelled or declined after eligibility changes.
- The editor represents durable group policy, not a member's effective access. Deployment availability and workspace roles are checked separately during discovery, submission, and approval; changes to those ceilings do not rewrite saved group choices.
- Requests refer to canonical public feature identifiers. Private resource names, preview blocks, deployment-disabled integrations, and unknown tenant model names are excluded from discovery.
- Fulfillment updates the current governing group. The preview lists every required change, including parent restrictions, and a conservative upper bound of affected people/workspaces. It does not create individual grants or move members between groups.
- Approval rechecks administrator authority, requester membership identity, workspace ownership, entitlement at admission, organization preference, group resolution, and the preview fingerprint. Membership, policy, or scope changes require a fresh review or request.
- The group/credit-limit update, final request record, notification enqueue, and organization webhook event (`access_request.created` / `access_request.resolved`) share one database transaction. The final decision stores its original change and impact for history; later policy edits do not rewrite it.
- One pending request per requester/scope/target is enforced by a database index and organization serialization. Member cap requests share an organization-wide key. Submission is bounded to 100 requests per rolling 24 hours and 100 pending requests per requester/organization, in addition to HTTP rate admission.
- A usage request increases the existing member credit cap. It does not change the pooled organization budget, buy credits, or alter temporary request-rate limits.
- A group may require approval for invitations (`invitationApproval: 'required'`). The setting belongs to the inviter's group in the workspace, not to the workspace: a workspace admin it governs who is not an organization owner or admin then files one workspace membership request per organization member and workspace instead of inviting; people outside the organization are refused by address. Organization owners and admins approve these requests and are exempt: they add members directly (without `invitations.send`), and invite anyone else under `invitations.send`. Approval adds only that person, at the requested permission or a lower one. Directory-owned access (SCIM group mappings) is refused at filing and shown as not applicable in review. These requests expire after 30 days (the `expire-access-requests` cron closes them), are closed once the person gets that access or more through setting access, an organization admin's invitation, the role editor, or accepting an invitation (directory provisioning and platform-admin grants are exempt and leave the request open until it expires or the review shows it already satisfied), and are cancelled when the workspace is deleted or leaves the organization, or the person leaves the organization.
- The same rule holds wherever a governed workspace admin could add access: sending and resending invitations, raising a pending invitation's permission, raising a member's role in the role editor (lowering stays allowed), and accepting an invitation. An invitation accepted after its inviter came under approval, or left the organization, grants everything else it carries, while each workspace it would have added the invitee to becomes a request the inviter files, when they still can; the acceptance reports those workspaces as pending approval, or as withheld when no request could be filed. An organization invitation whose every grant is withheld still makes the invitee a member.
- Approval applies only to an organization's shared workspaces. A member workspace's sharing stays under the group's ordinary invitation setting, and setting access by hand there stays refused. Directory provisioning (SCIM), the platform admin API, structural moves and workspace creation are exempt by design. Forking a workspace copies the source's roster, so nobody gains access they did not have, and is exempt too.
- Only the person a membership request adds and the workspace admin who filed it are party to it, and neither can resolve it. A key never files a membership request, so it is never party to one. Other request kinds keep their own rule: a key or an admin may file and resolve them.
- Resolve bodies grow per kind, not per shape: `apply` carries the preview's `expectedFingerprint`, and each kind that needs a reviewer's input adds one optional apply field named for that kind (`newLimitCredits` for a credit cap, `permission` for a workspace membership). The resolver validates the field against the request's kind at runtime and refuses it on any other kind, so a client sending a field the request does not take hears so instead of having it ignored. A per-kind resolver registry waits for the next kind.
- Notifications recheck current membership and reviewer authority. Outbox fan-out is bounded and replay-safe; delivery to an email provider remains at-least-once across a crash after send.

## Validation

Domain and application tests cover denial/delta parity, deployment ceilings, current authorization, duplicate submissions, stale previews, membership changes, monotonic credit increases, and outbox behavior. DOM tests cover locked pages, request-only block actions, keyboard order, and query reconciliation.

The PostgreSQL migration tests run in the integration layer against a disposable local test database:

```sh
TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/sim_test bun run --cwd apps/sim test --mode integration permission-access-requests-migration.integration.ts
```

Run that command from `packages/db`. The fixture uses a unique schema and verifies pending uniqueness across independent transactions, lifecycle constraints, default settings, and preservation of decision history.
