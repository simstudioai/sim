---
description: Test layers, naming, and Vitest mechanics for Sim
paths:
  - "**/*.test.ts"
  - "**/*.test.tsx"
  - "**/*.integration.ts"
  - "**/e2e/**"
  - "apps/sim/scripts/test-*-e2e.ts"
---

# Testing

A unit test is justified only for a failure type-check, audits, and integration/e2e can't see: security boundaries, billing math, executor semantics, parsers and algorithms with edge cases, cross-process wire contracts, and demonstrated regressions.

## Running

- Run with `bun run --cwd <workspace> test <paths>`; add `--mode integration` for `*.integration.ts`, or `bun run test:integration` for the Docker-backed run. Never `bunx vitest` (it fetches a different Vitest), and never pipe the runner through `grep`/`tail` where the pipe hides its exit code.
- `*.live.test.ts` (provider APIs, hosted sandboxes, local runtimes) stays out of the CI test run (the sandbox workflow runs `kubernetes.live.test.ts` through `test-sandbox-kubernetes-e2e.ts`). Locally: `bun run --cwd apps/sim test --mode live <file>`.
- Integration mode installs no global mocks; declare fixtures with `vi.mock` in the file. Files run serially against one shared database, so isolate with a unique schema or generated ids and clean up in `afterAll`.
- Never exclude a failing suite in `apps/sim/vitest.config.ts`: fix it or delete it.
- Name `describe`/`it` for the behavior and condition (`it('rejects a token issued for another workspace')`), never the implementation (`it('calls verifyToken')`).

## Flaky tests

Fix the nondeterminism: pin the clock (`vi.useFakeTimers({ toFake: ['Date'] })` + `vi.setSystemTime`), give each test its own ids and rows, wait on the condition rather than a delay, and import statically so cold imports stay out of the timeout. Never add a retry, skip, or longer timeout to make one pass; raise a budget only when run history shows the budget is wrong, and record that evidence beside it.

## Mocks

- `apps/sim/vitest.setup.ts` is the authoritative list of global mocks; drive them through their `@sim/testing` knobs. For any other module, find its central mock with `rg "vi.mock\('<module id>', \(\) => \w+Mock\)" apps packages` and drive `xMockFns.*`. Central-mock error classes are copies, not `OrchestrationError`/`HttpError` subclasses: throw the real class when a test needs that branch.
- No central mock yet and you need one in a third file: add `packages/testing/src/mocks/<name>.mock.ts` (`<name>Mock` + `<name>MockFns`, every runtime export, no heavy imports).
- Principals come from `@sim/testing/factories/principal.factory` (pass `audience` when it's checked).
- Import one `@sim/testing` subpath, never the barrel: it costs module-fetch time per file.
- Shared config resets call history and spies, but not an implementation installed on a central mock's `vi.fn`: `mockFoo.mockReturnValue(...)` carries into later tests. Prefer `*Once`, or `mockReset()` (restores the default) in `beforeEach`.
- Node is the default environment; add `/** @vitest-environment jsdom */` only when the test needs the DOM. A source with both keeps them in `x.test.ts` and `x.dom.test.ts(x)`; the docblock, not the suffix, sets the environment.

## Performance

Wall time is bound by the single Vite server thread serving every module fetch and `vi.mock` resolve, so the lever is fewer modules and mocks per file, not more workers.

- `vi.hoisted()` + `vi.mock()` + static imports. No `vi.resetModules()` + `vi.doMock()` + dynamic `import()`, except for a module that caches a singleton at module scope.
- No `vi.importActual()`/`importOriginal` partial mock of a module with a central mock.
- Mock heavy graphs the test doesn't need and the setup doesn't already mock: `@/blocks`, `@/triggers/registry`, `@/tools/generated/*`.
