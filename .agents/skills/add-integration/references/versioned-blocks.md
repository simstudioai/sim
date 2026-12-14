# Versioned (V2) integrations

Read this when creating V2 versions of an existing integration (API-aligned outputs) or sunsetting a V1 block.

If creating V2 versions (API-aligned outputs):

1. **V2 Tools** - Add `_v2` suffix, version `2.0.0`, flat outputs
2. **V2 Block** - Add `_v2` type, use `createVersionedToolSelector`
3. **V1 Block** - Add `(Legacy)` to name, set `hideFromToolbar: true`, and add
   `sunset: { status: 'legacy', replacedBy: '{service}_v2' }` — `check-block-registry`
   fails a legacy block with no `replacedBy`, and the amber legacy badge plus its
   click-to-upgrade action read from that field. A credential-only successor is the
   exception to the rename: neither block is renamed, the legacy block keeps its name and
   the successor inherits it by spreading the legacy block (`add-block` → Credential-only
   successor). After adding or changing `replacedBy`, run `bun run generate:block-successors`,
   commit `apps/sim/lib/permission-groups/block-successors.generated.ts`, and verify with
   `bun run check:block-successors`.

   **Only add `replacedBy` once the target is GA.** The same check also fails when
   the target is unregistered, itself sunset, or still `preview: true`. If v2 is
   preview-gated, leave v1 alone until GA and drop `preview` in the *same commit*
   that adds the sunset — splitting them breaks the build in between.
4. **Registry** - Register both versions

```typescript
// In registry
{service}: {Service}Block,        // V1 (legacy, hidden)
{service}_v2: {Service}V2Block,   // V2 (visible)
```
