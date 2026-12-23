---
description: Isolated-vm sandbox worker security policy. Hard rules for anything that lives in the worker child process that runs user code.
paths:
  - "apps/sim/lib/execution/isolated-vm-worker.cjs"
  - "apps/sim/lib/execution/isolated-vm-host.cjs"
  - "apps/sim/lib/execution/isolated-vm-remote.ts"
  - "apps/sim/lib/execution/isolated-vm.ts"
  - "apps/sim/lib/execution/sandbox/**"
  - "apps/sim/sandboxes/**"
---

# Sim Sandbox — Worker Security Policy

The isolated-vm worker child process at
`apps/sim/lib/execution/isolated-vm-worker.cjs` runs untrusted user code inside
V8 isolates, so the process is a trust boundary: a V8 escape owns whatever the
process can reach. A worker runs many executions at once, from any tenant, so
even with only `isolated-vm` and tenant-scoped brokers an escape can reach every
execution the worker holds at that moment; with a Stripe key or a DB connection,
it leaks the whole service.

## Hard rules

1. **No app credentials in the worker process**. The worker must not hold, load,
   or receive via IPC: database URLs, Redis URLs, AWS keys, Stripe keys,
   session-signing keys, encryption keys, OAuth client secrets, internal API
   secrets, or any LLM / email / search provider API keys. If you catch yourself
   `require`'ing `@/lib/auth`, `@sim/db`, `@/lib/uploads/core/storage-service`,
   or anything that imports `env` directly inside the worker, stop and use a
   host-side broker instead. This includes the OS environment: the worker is
   spawned with the explicit allowlisted env from `buildWorkerEnv()` in
   `isolated-vm.ts` — never spawn it without an `env` option (Node would copy
   the app's full `process.env`, secrets included, into the worker).

2. **Host-side brokers own all credentialed work**. The worker can only access
   resources through `ivm.Reference` / `ivm.Callback` bridges back to the host
   process. The brokers are `workspaceFileBroker` and `simApiBroker` in
   `apps/sim/lib/execution/sandbox/brokers/`, and `workflowTestBrokers` in
   `apps/sim/lib/workflow-tests/brokers.ts`; adding or changing one requires
   co-reviewing this file.

3. **Host-side brokers must scope every resource access to a single tenant**.
   The `SandboxBrokerContext` carries `workspaceId` when the run has one. Any new broker that
   accesses storage, DB, or an external API must use `ctx.workspaceId` to scope
   the lookup — never accept a raw path, key, or URL from isolate code without
   validation. The one exception is `simApiBroker`, which code mode runs with no
   workspace: each call goes through `callSimApi` (`apps/sim/lib/api/mcp/code-mode.ts`)
   to the same API dispatcher as the caller's own requests, so it reaches exactly
   what the caller's credential may, with that credential held on the host.

4. **Nothing that runs in the isolate is trusted, even if we wrote it**. The
   task `bootstrap` and `finalize` strings in `apps/sim/sandboxes/` execute
   inside the isolate. They must treat `globalThis` as adversarial — no pulling
   values from it that might have been mutated by user code. The hardening
   script in `executeTask` undefines dangerous globals before user code runs.

## Checklist for changes to `isolated-vm-worker.cjs`

Before landing any change that adds a new `require(...)` or `process.send(...)`
payload or `ivm.Reference` wrapper in the worker:

- [ ] Does it load a credential, key, connection string, or secret? If yes,
      move it host-side and expose as a broker.
- [ ] Does it import from `@/lib/auth`, `@sim/db`, `@/lib/uploads/core/*`,
      `@/lib/core/config/env`, or any module that reads `process.env` of the
      main app? If yes, same — move host-side.
- [ ] Does it expose a resource that's workspace-scoped without taking a
      `workspaceId`? If yes, re-scope.
- [ ] Did you update the broker limits (`IVM_MAX_BROKER_ARGS_JSON_CHARS`,
      `IVM_MAX_BROKER_RESULT_JSON_CHARS`, `IVM_MAX_BROKERS_PER_EXECUTION`) if
      the new broker can emit large payloads or fire frequently?
- [ ] Does the worker read a new env var? Add it to the `buildWorkerEnv()`
      allowlist in `isolated-vm.ts` **and** to the allowlist regression test in
      `isolated-vm.test.ts` — the worker does not inherit the app environment,
      so an un-allowlisted var is simply absent in the child. If the app owns
      its value, put it in `appWorkerEnv()` and add it with its accepted shape
      to `CLIENT_WORKER_ENV` in `isolated-vm-host.cjs`, so a remote worker
      gets the same value.
- [ ] Does the host send the worker a new message type? Add it to
      `ALLOWED_INBOUND_TYPES` in `isolated-vm-host.cjs`, or remote workers
      never receive it.

## Where the worker runs

The pool in `isolated-vm.ts` opens each worker either as a local child process
or, when `IVM_REMOTE_WORKER_URL` is set (with `IVM_REMOTE_WORKER_TOKEN`; a URL
without a valid token fails executions rather than falling back), as a
WebSocket connection to `isolated-vm-host.cjs`, which runs the same worker in a
dedicated service that holds no platform credentials. The env decides the
target once per process. Every rule in this file applies in both modes.

- `fetch()` and brokers always run in the app. The host only relays the
  worker's messages, so it needs no network access of its own and never gets
  a broker implementation.
- The app opens another connection, up to `IVM_POOL_SIZE`, whenever every open
  one is busy, so sustained load spreads across hosts and the fleet's average
  CPU (what it scales on) follows demand. Work already sent never moves, and
  such a spare connection failing never makes the host count as unavailable.
- A remote target never falls back to a local child process. A failed
  connection (unreachable, token refused, worker never ready) is retried on a
  fresh connection after a short backoff, so a load balancer can route around
  one dead host. The host counts as unavailable after 3 failures in a row with
  no worker becoming ready, or a second failure once they have lasted 5 s,
  and only after the other connections still opening have failed too. Then
  queued and new executions with no live worker fail at once with a system
  error, and nothing reconnects for 5 s; the first execution after that window
  reconnects, so recovery is automatic. A busy refusal restarts the count, and
  a failure more than 5 s after the previous one starts a new run. A busy
  host accepts the upgrade and then closes with 1013 (at capacity) or 1012
  (draining), and the app keeps those executions queued, up to
  `IVM_QUEUE_TIMEOUT_MS`. Never refuse the upgrade itself to signal busy: a
  WebSocket client cannot read the HTTP status, so the app treats every refused
  upgrade as an unreachable host.
- One frame is capped at 128 MiB, the isolate's memory limit:
  `REMOTE_WORKER_MAX_MESSAGE_BYTES` in the app and `MAX_MESSAGE_BYTES` on the
  host, which a boundary test keeps equal. The app refuses to send a larger
  frame, so it fails only its own execution, fetch or broker call. If the host
  received one, it would close the connection and fail every execution on it.
- The host accepts `IVM_HOST_TOKEN` and, during a rotation,
  `IVM_HOST_TOKEN_PREVIOUS`. When it turns a connection away (bad token,
  invalid frame, too much data before auth, capacity, draining), it logs the
  peer address and `X-Forwarded-For`, never the token. The `IVM_REMOTE_WORKER_*`
  settings never sync to Trigger.dev (`TRIGGER_OWNED_KEYS`), whose runs cannot
  reach the host and so use local workers.
- Changes to the worker message protocol must stay compatible with the
  previous release: the host and its clients roll out independently.

## What the worker *may* hold

- `isolated-vm` module
- Node built-ins: `node:fs` (only for reading the checked-in bundle `.cjs`
  files) and `node:path`
- The prebuilt library bundles under
  `apps/sim/lib/execution/sandbox/bundles/*.cjs`
- IPC message handlers for `execute`, `cancel`, `fetchResponse`,
  `brokerResponse`

The worker has **no host-side logger**: errors and diagnostics, including the
isolate's own console output, flow through IPC to the host, which has
`@sim/logger`. Adding `createLogger` or `@sim/logger` to the worker would pull in
the app's config and env.

Anything else is suspect.
