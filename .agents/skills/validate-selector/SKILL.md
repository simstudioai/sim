---
name: validate-selector
description: Audit a Sim dynamic selector across its declaration, browser-safe manifest, server attachment, provider primitive, and selectors.execute security boundary. Use when reviewing selector correctness, secret handling, scope authorization, or dead selector-only routes.
argument-hint: <selector-key-or-service>
---

# Validate Selector

Validate the complete path (declaration, manifest, context, attachment, provider primitive, shared executor), not only the provider adapter. `add-selector` holds the conventions. Search literal API paths as well as imports before declaring an old provider route or contract unused.

## Declaration and manifest

- Allowed context is minimal; readiness matches the provider request; list, pagination, search, detail, scope and stale-time metadata match the actual UX.
- `dependsOn` names the required source fields; canonical pairs contribute only their active member; action/trigger and connector surfaces build the same context.
- Exact `{{KEY}}` references stay unresolved in the browser and runtime references are omitted; embedded interpolation is forwarded unresolved and rejected by the server executor.

## Server boundary

`selectors.execute` accepts session, personal API key, OAuth token and delegated Copilot principals (internal route and `v2/selectors`). Confirm the shared executor owns this order, and the attachment duplicates none of it:

1. Authenticate the principal before parsing.
2. Load the canonical workflow/workspace and authorize read.
3. Manifest capability and exact-context allowlisting.
4. Exact environment-reference resolution on the server.
5. Credential use, workspace, and trusted provider/service binding.
6. Destination policy before any provider network access (`assertSelectorIntegrationAllowed` included).
7. Execution, then explicit option projection and sanitization.

Missing or unauthorized references and credentials must not be existence oracles; resolved secrets and raw upstream errors never reach responses, keys, caches, logs, audit or errors. Only projected `{ id, label, meta? }` options and bounded cursors cross. Browser-known literals and viewable values are not automatically protected, but context is never echoed wholesale.

Check the destination classification is honest and that internal selectors delegate to authorized use cases rather than querying in the adapter.

## Report

Critical, warning and suggestion findings. Critical: browser secret resolution, missing scope or credential authorization, unsafe destination binding, provider payload passthrough, plaintext egress. State which live-provider checks remain pending when disposable credentials are unavailable.
