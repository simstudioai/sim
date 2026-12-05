---
description: API contracts, route builders, and the requestJson client boundary
paths:
  - "apps/sim/app/api/**"
  - "apps/sim/lib/api/**"
  - "apps/sim/lib/**/application/**"
  - "apps/sim/hooks/queries/**"
---

# API Contracts and Routes

- Order of work for builder-backed routes: contract (`lib/api/contracts/<domain>.ts`) → operation and use case (`migrate-application-operation` skill) → route builder → `hooks/queries` hook via `requestJson` → component. The contract, operation, and use case must agree at definition time; auth and rate admission run before parsing; loading and authorization happen in the use case; the presenter returns only the success body.
- Reuse identifier schemas from `lib/api/contracts/primitives.ts` (`workspaceIdSchema`, …) instead of a fresh `z.string()`.
- The contract rule is boundary-only: tools, blocks, triggers, connectors, realtime handlers, and internal helpers may use Zod directly.
- Raw `withRouteHandler` is only for protocol or lifecycle exceptions (streaming, multipart control, large-body admission, OAuth, public execution); such a route still consumes contracts through `parseRequest` from `@/lib/api/server`.
- `app/api/v1/**` routes use `app/api/v1/middleware.ts` for auth, rate limiting, and workspace access, and each handler calls `parseRequest` with its contract; never reimplement auth or rate limiting per route. `/api/v2` conventions are in the `v2-api-conventions` skill.

## Reviewing a contract diff

Read it like a DB migration; CI catches structure, not these:

- `optional()` allows omission, `nullable()` allows `null`; chaining both makes a tri-state that's almost never wanted.
- The response schema matches the route's actual JSON: walk every response callsite against it. This is the most common drift bug.
- Error messages name the problem (`'fileName cannot be empty'`, not `'Required'`); cross-field refines use `superRefine` with a `path`.
- Bound arrays, strings (IDs, names), and numbers (limits, sizes).
- Discriminated unions over plain unions when the wire has a discriminant, so clients narrow exhaustively.
