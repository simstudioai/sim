# Copilot, tool runtimes, and selectors

Read this when an in-scope entry point is a Copilot tool, another tool runtime, or selector dispatch.

## Copilot

Copilot is a surface adapter, not a separate application layer. If an HTTP or other surface already uses an application use case, Copilot calls that exact use case rather than reimplementing protected business behavior under `lib/mothership`.

Create one domain-level Copilot application adapter with `createCopilotApplicationAdapter` instead of constructing delegated principals in every tool:

```ts
executeCopilotWidgetUseCase(context, renameWidget, input, { resourceId })
```

That adapter must:

- Require a trusted server-authored Copilot execution marker.
- Require the authenticated subject, canonical workspace, tool-call or execution identity, and required audience or lifecycle scope.
- Construct the shared delegated `Principal` in one place.
- Optionally bind the canonical resource scope after trusted resolution.
- Verify that the use case exposes a registered code-defined operation, using the domain's exact immutable operation registry so operation-object membership and identity are checked centrally.
- Call the application use case directly.

Never construct authoritative delegation from model-provided workspace IDs, user IDs, operation IDs, resource scope, or permission tags. Model arguments are requested targets only and must be checked against trusted execution context and canonical data.

Tool handlers own argument aliases, resumable legacy names, abort checks, tool-call reporting, and tool-specific presentation. They must not query managers directly for protected operations, manually authorize, or implement protected business behavior. If a Copilot-only compound action expresses real domain behavior, define a surface-neutral domain operation and application use case for it.

A Copilot reference helper may translate a path to a resource only by calling an authorized application resolver under the intended semantic operation. Passing a code-defined operation object is acceptable; passing a model-provided operation string is not. An immediate same-request resolver followed by the operation may reuse one trusted principal, though the application operation still performs its own canonical authorization. Fresh authentication and authorization are required across lifecycle boundaries: resumed tool calls, executor callbacks, queued or background work, upload control legs and finalization, durable completion, and long-running provider operations. When resolution and execution form one business operation, need a consistent snapshot, or appear repeatedly together, prefer a top-level application use case such as `renameWidgetByReference`.

Surface adapters must not compose protected mutations. An atomic compound action requires one top-level semantic domain operation and application use case that owns the transaction and authoritative result. An explicitly best-effort application command may coordinate multiple operations only when it defines hard input and expansion caps, cancellation checkpoints, partial-result semantics, audit behavior, and rate/quota policy.

Map expected typed errors to safe tool results. Unknown errors become generic system/retryable messages while full causes stay in server logs. Never return raw database or storage errors to the model.

## Other internal or external tools

Treat every tool runtime as a surface adapter:

- Normalize its already-authenticated execution context into an existing `Principal` through one shared adapter for that runtime or domain.
- Call the same application use case used by HTTP and Copilot surfaces.
- Preserve the tool protocol's input, output, retry, and cancellation semantics.
- Keep authoritative workspace and subject scope server-authored.

An internal caller is not automatically trusted to bypass authorization. It must supply an explicit principal or use a deliberately designed service/delegation principal. If the current principal model cannot express its authority, stop and extend the identity model intentionally; do not fall back to an owner, uploader, creator, or arbitrary user ID.

External tool endpoints authenticate at their adapter exactly like public APIs. Do not authenticate again inside the application use case.

## Unified selector execution

Dynamic selector dispatch is the deliberate instance of trusted runtime selection. `selectors.execute` is defined and authorized once: it means "enumerate options while configuring a workflow or workspace resource." The browser supplies only a selector key from the exhaustive browser-safe manifest, scope, allowlisted context, and list/detail request. After canonical scope authorization, the use case selects the matching attachment from the exhaustive server-only registry.

Provider and internal attachments are trusted implementation adapters under that operation, not separate application operations. Do not create one operation per selector, provider, or listing endpoint. Attachments choose only code-defined credential/service binding, destination policy, provider primitive, and projection behavior; they must not accept a module, provider, service, operation kind, origin, or permission tag from the request. The `selectors.execute` use case owns reference resolution, credential authorization, provider invocation, sanitization, and safe result projection end to end.
