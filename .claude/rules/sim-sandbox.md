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

# Sandbox Worker Security

The isolated-vm worker (`apps/sim/lib/execution/isolated-vm-worker.cjs`) runs untrusted user code in V8 isolates, and the process is a trust boundary. A V8 escape owns whatever the worker process holds (the original `doc-worker.cjs` leaked production secrets via `/proc/1/environ`), so keep it to `isolated-vm` plus narrow host-side brokers.

## Rules

- No app credentials in the worker: no DB/Redis URLs, cloud, Stripe, session, encryption, OAuth, internal, or provider keys, and nothing that imports `@/lib/auth`, `@sim/db`, `@/lib/uploads/core/*`, `@/lib/core/config/env`, or a logger that reads app config. Errors flow over IPC to the host.
- Credentialed work runs host-side in brokers (`lib/execution/sandbox/brokers/`: `workspace-file.ts`, `sim-api.ts`), reached through `ivm.Reference`/`ivm.Callback`. A new broker needs co-review of this file.
- Brokers scope every access to one tenant via `ctx.workspaceId` (optional on `SandboxBrokerContext`: refuse when a workspace-scoped broker gets none) and authorize with the host-side `filePrincipal`/credential, which never crosses into the isolate. Never trust a raw path, key, or URL from isolate code.
- Code that runs in the isolate is untrusted even if we wrote it: task `bootstrap`/`finalize` strings in `apps/sim/sandboxes/` treat `globalThis` as adversarial.
- Raise the broker limits (`IVM_MAX_BROKER_ARGS_JSON_CHARS`, `IVM_MAX_BROKER_RESULT_JSON_CHARS`, `IVM_MAX_BROKERS_PER_EXECUTION`) when a broker emits large payloads or fires often.
- A new worker env var goes in the `buildWorkerEnv()` allowlist in `isolated-vm.ts` and its regression test: the worker doesn't inherit `process.env`, so an unlisted var is simply absent. If the app owns the value, put it in `appWorkerEnv()` and add its accepted shape to `CLIENT_WORKER_ENV` in `isolated-vm-host.cjs`, so remote workers get it too.

## Remote workers

With `IVM_REMOTE_WORKER_URL` set and the `isolated-vm-local-workers` kill switch off, the pool connects to `isolated-vm-host.cjs`, which runs the same worker in a service with no platform credentials. Every rule applies in both modes.

- `fetch()` and brokers always run in the app; the host only relays, so it needs no network access and never gets a broker implementation.
- A remote target never falls back to a local child process: an unreachable host, or a missing or too-short `IVM_REMOTE_WORKER_TOKEN`, fails executions with a system error.
- The worker message protocol stays compatible with the previous release: host and clients roll out independently.
