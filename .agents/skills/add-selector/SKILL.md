---
name: add-selector
description: Add or update a Sim dynamic selector using the shared manifest, server attachment, and selectors.execute path. Use for provider-backed, internal, or local option lists referenced by block, trigger, or connector selectorKey fields.
argument-hint: <selector-key>
---

# Add Selector

Every remote selector executes through the authorized `selectors.execute` operation; the browser never resolves credentials or calls a provider directly. Start from `apps/sim/lib/selectors/manifest.ts`, `context.ts`, `server/types.ts`, and the nearest existing attachment.

## Classify

- `provider-server`: contacts an external provider or uses provider credentials. Attachment under `lib/selectors/server/providers/`.
- `internal-server`: reads protected Sim data through an existing authorized use case. Attachment in `lib/selectors/server/internal.ts`.
- `local`: pure browser-safe data, no credentials, references or network. `lib/selectors/client/local.ts`.

The manifest entry is data only (allowed context, readiness, scope kinds, capabilities, stale time) because it ships to the browser.

## Context

Declare `dependsOn` on the consuming field; the shared builder sends only declared, active dependencies. Add a new `SelectorContextKey` only for a real, reusable dependency, allow it explicitly per manifest entry, and never send a full block or connector config.

## Attachment

- **Credentials**: stored credentials declare the exact context field and trusted `serviceIds`, and pass actor-use, workspace and provider binding checks. Raw-connection selectors instead validate the connection material projected from their allowed context and bind it to a deliberate destination policy. Trust no provider, service, operation kind, origin or module name supplied by the browser.
- **Destination policy**, chosen deliberately: `fixed` (origin in code), `credential-bound` (origin derived from or verified against the authorized credential), `user-controlled` (the user picks it; hidden use-only authentication then needs an explicit security policy, never by default).
- **Provider reuse**: call a server-only provider listing primitive. Never import a route handler or make an internal HTTP request. A provider route survives only with a proven non-selector caller, as a thin caller of the same primitive; no selector-only routes or contracts.
- **Output**: return only explicitly projected `{ id, label, meta? }` options; never echo context or credential material. The shared executor owns authorization, reference resolution, error projection and sanitization; pass its abort signal through.

## UI

Point the field at `selectorKey` with its `dependsOn`; keep connector selector/manual canonical pairs and fork reconfiguration intact. Static `options` need no selector. Don't add a client provider fetcher, provider-specific query key, selector-specific token request, or selector route. Query identities stay opaque: no context values, references, credential ids, secrets, or hashes of them.

Add no context, token, or result caches; the only exception is the existing credential-service token cache for client-credential resolution, which has security-owner acceptance and must not be broadened.

## Tests

The shared executor tests own security behavior; don't add a per-attachment authorization matrix. Add an adapter test only for special behavior (pagination, nontrivial destination binding, provider-specific projection, raw-connection policy).
