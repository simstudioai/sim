# Versioned (V2) integrations

Read this when creating V2 versions of an existing integration (API-aligned outputs) or sunsetting a V1 block.

1. **V2 tools**: add the `_v2` suffix, version `2.0.0`, flat outputs.
2. **V2 block, legacy V1, registry and `replacedBy`**: `add-block` → "9. Register, triggers, versions" (V2 block) and
   `add-block/references/versioned-blocks.md`; regenerate with `add-block` → "10. Regenerate and validate".

**Only add `replacedBy` once the target is GA.** `check-block-registry` also fails when the target is
unregistered, itself sunset, or still `preview: true`. If v2 is preview-gated, leave v1 alone until
GA and drop `preview` in the *same commit* that adds the sunset: splitting them breaks the build in
between.
