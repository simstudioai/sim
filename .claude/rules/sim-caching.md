---
description: In-process caching with lru-cache and a ceiling, never hand-rolled TTL maps
paths:
  - "apps/sim/lib/**/*.ts"
  - "apps/sim/providers/**/*.ts"
  - "apps/sim/executor/**/*.ts"
  - "apps/sim/tools/**/*.ts"
---

# In-Process Caching

- First decide whether it's a cache. A lifecycle map (`activeStreams`, `pendingChildRuns`, `handlerRegistry`), whose keys are deleted when the tracked thing ends, stays a plain `Map`: a TTL races the lifecycle and a ceiling silently drops live state. A remote read keyed by tenant is a TTL cache: `LRUCache`, never `Map` + `Date.now()` arithmetic.
- `ttl` alone doesn't bound memory (expired entries linger until touched); `max` does. The ceiling is a backstop, not an operating limit: exceeding it evicts inside the TTL and drops the hit rate off a cliff. Entries are tens of bytes, so set it far above any plausible per-instance working set.
- Read with `!== undefined` whenever the value can be `false`, `0`, or `null`: `if (cached)` on a cached `false` re-queries every call for exactly the tenants the cache protects.
- Prefer `fetchMethod` + `cache.fetch(key)` for async read-through: TTL, coalescing, and eviction on rejection in one. The exception is a hung producer: `fetchMethod` has no settle deadline and the app pool has no `statement_timeout`, so where a wedged read would hold every caller for the whole TTL, wrap `coalesceLocally` (`@/lib/concurrency/singleflight`) around a read-through `LRUCache` (see `lib/api-key/byok-entitlement.ts`).
- No house wrapper over `lru-cache`: call sites differ (sync memoization with `updateAgeOnGet`, per-entry TTLs) and a wrapper just adds another pattern.

## Cache the gate, never the credential

- Entitlements, plans, and policies tolerate bounded staleness in the safe direction. Key material doesn't: revocation must be immediate, so read key rows fresh every call and cache only the entitlement around them (`getBYOKKey`).
- Never cache an outage as a negative answer: give the resolver `onError: 'throw'` and write the cache only on success (`resolveOrganizationPlan`).
- Where a human is waiting, read fresh. Keep two entry points (`isOrganizationBYOKEntitled` vs `isOrganizationBYOKEntitledCached`) so settings and management never tell an org that just upgraded it lacks a plan, while execution serves from cache.
- React `cache()` is request-scoped and does nothing in Trigger.dev workers, so a `cache()`-wrapped gate reached from the executor is uncached and runs per block. Use a real cache there.
- Add a per-key invalidator only when the writer runs in the same process as the readers (`invalidateSessionPolicyCache`). A Stripe-webhook entitlement change lands in one process while readers are per-worker: the TTL is the real mechanism, and the missing invalidator should say so.
