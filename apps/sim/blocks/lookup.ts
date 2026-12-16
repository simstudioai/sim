/**
 * Type lookups over a record keyed by block type, shared by the executable registry
 * (`@/blocks/registry`) and the display catalog (`@/blocks/display`) so both resolve a
 * type, its `_vN` versions and its newest version identically.
 */

/**
 * Normalize an external block type to its registry key form: dashes become
 * underscores (some external sources use either form).
 */
export function normalizeBlockType(type: string): string {
  return type.replace(/-/g, '_')
}

/**
 * Reads an entry by its own key only.
 *
 * The records are object literals with an intact prototype, so a bare bracket
 * lookup answers `constructor`, `toString`, `valueOf` and friends with an
 * inherited function. Those are truthy and carry no `type`, so every consumer
 * downstream treats them as a block and throws on the first field it reads — a
 * caller-supplied string turning into a 500. `getToolMetadata` guards the same
 * way for the same reason.
 */
export function ownEntry<T>(record: Readonly<Record<string, T>>, type: string): T | undefined {
  return Object.hasOwn(record, type) ? record[type] : undefined
}

/**
 * The digits of a `_vN` suffix, or `undefined` when the remainder is not a
 * version.
 *
 * Matched by string comparison rather than a `RegExp` built from the caller's
 * type: `GET /api/v2/blocks/{blockId}` accepts any string, so `[`, `(`, `*` or
 * `a{2,1}` would be interpolated into the pattern and throw a `SyntaxError`
 * during compilation — an unclassified 500 on a well-formed request.
 * `tools/tool-ids.ts` resolves the same `_vN` convention the same way.
 */
function parseVersionSuffix(suffix: string): number | undefined {
  if (!suffix || !/^\d+$/.test(suffix)) return undefined
  const version = Number.parseInt(suffix, 10)
  return Number.isSafeInteger(version) ? version : undefined
}

/** Every `_vN` key of a base type with its version, newest first. */
function versionedEntries<T>(
  record: Readonly<Record<string, T>>,
  baseType: string
): Array<{ type: string; version: number; entry: T }> {
  const prefix = `${baseType}_v`
  const versioned: Array<{ type: string; version: number; entry: T }> = []
  for (const key of Object.keys(record)) {
    if (!key.startsWith(prefix)) continue
    const version = parseVersionSuffix(key.slice(prefix.length))
    if (version !== undefined) versioned.push({ type: key, version, entry: record[key] as T })
  }
  return versioned.sort((left, right) => right.version - left.version)
}

/**
 * Every registered version of a base type, newest first, ending with the
 * unversioned base entry when there is one.
 *
 * A detail read walks these rather than taking the newest and hiding it,
 * because "newest" and "visible to this viewer" are different questions.
 * `slack_v2` is `preview`-gated while `slack` v1 deliberately stays in the
 * toolbar so the workspace has a Slack block at all — so resolving to the
 * newest and then hiding it answers `404` for a type the list is
 * simultaneously publishing. Walking down to the newest *visible* version is
 * what makes the two agree.
 */
export function versionCandidates<T>(record: Readonly<Record<string, T>>, type: string): T[] {
  const normalized = normalizeBlockType(type)
  const candidates = versionedEntries(record, normalized).map(({ entry }) => entry)
  const base = ownEntry(record, normalized)
  if (base) candidates.push(base)
  return candidates
}

/**
 * The canonical (highest-version) entry for a base type, with its key. Handles
 * versioned variants like `confluence_v2`: callers pass `confluence` and
 * receive the latest implementation.
 */
export function resolveLatestEntry<T>(
  record: Readonly<Record<string, T>>,
  baseType: string
): { type: string; entry: T } | undefined {
  const normalized = normalizeBlockType(baseType)
  const [latest] = versionedEntries(record, normalized)
  if (latest) return { type: latest.type, entry: latest.entry }
  const entry = ownEntry(record, normalized)
  return entry ? { type: normalized, entry } : undefined
}
