#!/usr/bin/env bun
/**
 * Enforces the project's React Query (TanStack Query v5) conventions.
 *
 * `bun fmt` and `check-api-validation-contracts.ts` cover formatting and the
 * raw-fetch / contract boundary. This script catches React-Query-specific
 * anti-patterns that neither covers:
 *
 *   1. missing-stale-time   — useQuery/useInfiniteQuery/useSuspenseQuery without an explicit `staleTime`
 *   2. queryfn-no-signal    — an inline `queryFn` that takes no args (cannot forward the AbortSignal)
 *   2b. stale-time-literal  — `staleTime` given as a numeric literal rather than a named constant, so a
 *                             server prefetch hydrating the same key cannot import the one value and the
 *                             two drift apart silently. `0` is exempt: it is a sentinel meaning "always
 *                             refetch", not a duration anyone tunes.
 *   3. inline-query-key     — `queryKey: ['literal', ...]` instead of a colocated key factory
 *   4. key-factory-no-root  — a `*Keys` factory in hooks/queries/** or ee/<feature>/hooks/** without
 *                             an `all` root key
 *   5. key-fetch-arg-drift  — an identifier the queryFn forwards into the fetch (e.g. `workspaceId`)
 *                             that is absent from the queryKey, so distinct fetch args collide on one
 *                             cache entry. Conservative: only bare camelCase identifiers (never the
 *                             requestJson contract arg, PascalCase/SCREAMING constants, or signal/
 *                             pageParam machinery) are checked, and only when both a queryKey and an
 *                             inline-arrow queryFn with a recognizable call are present.
 *   6. unbounded-status-poll — an inline `refetchInterval` function whose on/off decision tests an
 *                             in-flight state (a status, or a pending/processing/running flag): a
 *                             ternary whose condition names it with `false` on a branch, or an
 *                             `if` that names it and returns `false` on its branch or after it.
 *                             Work the server leaves in a non-terminal state otherwise costs one
 *                             request every few seconds, per open tab, for as long as the tab is
 *                             open. The poll needs a terminal bound: an age check in that same
 *                             condition (`Date.now() - startedAt < MAX_MS`, from a server timestamp), or
 *                             an annotation naming the server mechanism that settles the state (a
 *                             stalled flag the server computes, a reaper, a TTL). Detection is
 *                             lexical, so it misses a poll passed as a named function
 *                             (`refetchInterval: pollWhileRunning`) and an in-flight predicate whose
 *                             name is outside IN_FLIGHT.
 *   7. eager-refetch        — `refetchOnMount: 'always'` or `refetchOnWindowFocus: 'always'`. Both
 *                             bypass `staleTime`, so every reader that mounts or every focus sends a
 *                             request; a surface that needs it says why in an annotation.
 *                             `refetchOnWindowFocus: true` is not flagged: it still respects
 *                             `staleTime`.
 *   8. query-hook-location  — `useQuery`, `useQueries`, `useInfiniteQuery`, `useSuspenseQuery`,
 *                             `useSuspenseQueries`, `useSuspenseInfiniteQuery` or `useMutation`
 *                             imported from `@tanstack/react-query` outside the query-hook layers
 *                             (`hooks/queries/**`, `ee/<feature>/hooks/**`) and `apps/sim/scripts/`.
 *                             A query written in a component has no key factory, shared stale time
 *                             or invalidation the rest of the app can reach, so the next surface
 *                             reading the same data writes it again. `useQueryClient`, types and
 *                             helpers (`skipToken`, `keepPreviousData`) are fine anywhere.
 *   9. loading-error-flag   — `isLoadingError` outside `lib/api/client/`. It is false once a
 *                             refetch fails over cached data, so a refused read (401/403/404) keeps
 *                             showing what the viewer may no longer see; read
 *                             `readableData(query)` or `isBlockingQueryError(query)` from
 *                             `@/lib/api/client/errors` instead.
 *  10. workspace-query-fanout — `useQueries` or `useSuspenseQueries` with `queries` mapped inline over a
 *                             workspace roster (`workspaces`, `(workspaceIds ?? [])`,
 *                             `orgWorkspaces.filter(…)`), so it sends one request per workspace
 *                             (`.claude/rules/sim-react-performance.md` "One request per org, not per
 *                             workspace"). Read across workspaces with one org-scoped request, or fetch
 *                             only the picked workspace on intent. The rule keys on the list's name, so
 *                             a picked subset named that way counts too; a hoisted array, or a
 *                             workspace-id list named otherwise, is left to review. Read from the AST.
 *
 * Zero tolerance across apps/sim/**: any violation fails.
 *
 * Escape hatch: put `// rq-lint-allow: <reason>` on the line directly above the
 * flagged construct (up to 3 preceding comment lines tolerated). The reason must
 * be non-empty.
 *
 * Usage: bun run scripts/check-react-query-patterns.ts
 */
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  boundName,
  isCallExpression,
  isMemberExpression,
  lineOf,
  type Node,
  parseSource,
  propertyKeyName,
  unwrap,
  walk,
} from './source-conventions/core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const APP_DIR = path.join(ROOT, 'apps/sim')

/**
 * The query-hook layers, where every `*Keys` factory must expose an `all` root key: the shared
 * `hooks/queries/**` and each enterprise feature's own `ee/<feature>/hooks/**`.
 */
const QUERY_HOOKS_PATH = /^apps\/sim\/(?:hooks\/queries|ee\/[^/]+\/hooks)\//
const SKIP_DIRS = new Set(['node_modules', '.next', '.turbo', 'coverage', 'dist', 'build'])
const ALLOW = 'rq-lint-allow:'

type Category =
  | 'missing-stale-time'
  | 'stale-time-literal'
  | 'queryfn-no-signal'
  | 'inline-query-key'
  | 'key-factory-no-root'
  | 'key-fetch-arg-drift'
  | 'unbounded-status-poll'
  | 'eager-refetch'
  | 'query-hook-location'
  | 'loading-error-flag'
  | 'workspace-query-fanout'

interface Violation {
  file: string
  line: number
  category: Category
  message: string
  snippet: string
}

const SUGGESTION: Record<Category, string> = {
  'missing-stale-time':
    'add an explicit staleTime (default 0 is rarely correct); e.g. staleTime: 60 * 1000',
  'stale-time-literal':
    'assign staleTime from a named exported constant (e.g. ENTITY_LIST_STALE_TIME) so a server ' +
    'prefetch on the same query key can import the one value instead of restating it',
  'queryfn-no-signal':
    'destructure the AbortSignal: queryFn: ({ signal }) => fetchX(..., signal) and forward it',
  'inline-query-key':
    'use a colocated hierarchical key factory (entityKeys.list(id)) instead of an inline literal key',
  'key-factory-no-root':
    'every *Keys factory in a query-hook layer must expose an `all` root key for prefix invalidation',
  'key-fetch-arg-drift':
    'every identifier the queryFn passes to fetch/requestJson must also appear in the queryKey — ' +
    'otherwise distinct fetch args collide on one cache entry (cross-tenant/param cache collision)',
  'unbounded-status-poll':
    'prefer a stalled flag the server computes; else stop polling work older than any live run could be ' +
    '(Date.now() - <server timestamp> compared with a limit, in the same condition), or annotate ' +
    '`// rq-lint-allow: <what settles it>` naming the server reaper or TTL',
  'eager-refetch':
    'drop it and let staleTime decide; a surface that must refetch on every mount or focus needs ' +
    '`// rq-lint-allow: <reason>` above the line',
  'query-hook-location':
    'move the query or mutation into a hook in hooks/queries/<entity>.ts (or ee/<feature>/hooks/), ' +
    'beside its key factory, and call that hook here (.claude/rules/sim-queries.md)',
  'loading-error-flag':
    'read the data through readableData(query), or branch on isBlockingQueryError(query), from ' +
    '@/lib/api/client/errors: isLoadingError misses a refused refetch over cached data',
  'workspace-query-fanout':
    'read across workspaces with one org-scoped request, or fetch only the picked workspace on intent ' +
    '(.claude/rules/sim-react-performance.md "One request per org, not per workspace")',
}

async function listSources(dir: string, out: string[] = []): Promise<string[]> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) await listSources(full, out)
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name))
      out.push(full)
  }
  return out
}

/** Returns the substring of `src` for the balanced bracket group starting at `open` (index of the opening bracket). */
function matchBalanced(src: string, open: number, openCh: string, closeCh: string): string {
  let depth = 0
  let inStr: string | null = null
  for (let i = open; i < src.length; i++) {
    const ch = src[i]
    const prev = src[i - 1]
    if (inStr) {
      if (ch === inStr && prev !== '\\') inStr = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch
      continue
    }
    if (ch === openCh) depth++
    else if (ch === closeCh) {
      depth--
      if (depth === 0) return src.slice(open, i + 1)
    }
  }
  return src.slice(open)
}

function lineAt(content: string, index: number): number {
  let line = 1
  for (let i = 0; i < index && i < content.length; i++) if (content[i] === '\n') line++
  return line
}

/** True if a `// rq-lint-allow: <reason>` annotation sits within the 3 lines above `line` (1-based). */
function hasAllow(lines: string[], line: number): boolean {
  for (let i = line - 2; i >= 0 && i >= line - 5; i--) {
    const text = lines[i]?.trim() ?? ''
    if (text.includes(ALLOW)) {
      const reason = text.slice(text.indexOf(ALLOW) + ALLOW.length).trim()
      return reason.length > 0
    }
    if (text.length > 0 && !text.startsWith('//') && !text.startsWith('*')) break
  }
  return false
}

/**
 * The optional explicit type argument on a query call — `useQuery<Row[]>({ ... })`.
 *
 * Matched rather than ignored because a call carrying one is still a query call: without this
 * the scan skipped every generically-typed query, including ten in `hooks/queries`, which then
 * reported zero violations while never having looked at them. One level of nesting is enough
 * for the shapes that occur here (`useQuery<Record<string, T>>`).
 */
const TYPE_ARGS = String.raw`(?:\s*<[^<>()]*(?:<[^<>()]*>[^<>()]*)*>)?`

const QUERY_CALL = new RegExp(
  String.raw`\b(useQuery|useInfiniteQuery|useSuspenseQuery|useSuspenseInfiniteQuery)${TYPE_ARGS}\s*\(`,
  'g'
)

/**
 * `useQueries` nests its option objects one level deeper — `useQueries({ queries: [ {...} ] })` —
 * so the single-object walk above would read the wrapper and see one `staleTime` anywhere inside
 * the array as covering every entry. It gets its own pass that visits each entry.
 */
const USE_QUERIES_CALL = new RegExp(String.raw`\buseQueries${TYPE_ARGS}\s*\(`, 'g')

/**
 * Every top-level `{ ... }` inside a `queries` value, whether written as an array literal or
 * produced by a `.map(...)` callback — both forms put each query's options in a brace group at
 * the same nesting depth, so one balanced scan covers them.
 */
function splitObjectLiterals(value: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = -1
  let inStr: string | null = null
  for (let i = 0; i < value.length; i++) {
    const c = value[i]
    if (inStr) {
      if (c === inStr && value[i - 1] !== '\\') inStr = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      inStr = c
      continue
    }
    if (c === '{') {
      if (depth === 0) start = i
      depth++
      continue
    }
    if (c === '}') {
      depth--
      if (depth === 0 && start !== -1) {
        out.push(value.slice(start, i + 1))
        start = -1
      }
    }
  }
  return out
}

/**
 * Whether a `staleTime` value is a named constant rather than a literal duration.
 *
 * `0` is allowed: it is the sentinel for "always refetch", not a number anyone tunes, and the
 * drift this rule prevents cannot occur when there is no window to keep in step.
 */
function isNamedStaleTime(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed === '0') return true
  return !/^[0-9]/.test(trimmed)
}
const QUERYFN_NOARG = /queryFn\s*:\s*(?:async\s+)?\(\s*\)\s*=>/
const QUERYFN_PRESENT = /queryFn\s*:/
const INLINE_KEY = /queryKey\s*:\s*\[\s*[`'"]/
const EAGER_REFETCH = /\brefetch(?:OnMount|OnWindowFocus)\s*:\s*['"]always['"]/
const REFETCH_INTERVAL = /\brefetchInterval\s*:/g
/** An inline arrow: `(query) =>`, `({ state }) =>`, `data =>`. */
const ARROW_FUNCTION = /^(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/
/** Text naming work that is still in flight: a status field, or a non-terminal state or flag. */
const IN_FLIGHT =
  /[sS]tatus\b|['"`](?:pending|processing|running|queued|preparing|activating|syncing|in_progress|choosing|starting)['"`]|Pending|Processing|Running|Syncing|InFlight|isActive/
/** The work's age, `Date.now() - startedAt` (or `startedAt - Date.now()`), compared against a limit. */
const AGE_DIFFERENCE = /\bDate\.now\(\)\s*-|-\s*Date\.now\(\)/
const COMPARISON = /[<>]/

/**
 * Where an expression ending just before `end` begins: the nearest unmatched opening bracket,
 * statement boundary, `return`, or arrow at the same depth.
 */
function expressionStart(text: string, end: number): number {
  let depth = 0
  for (let i = end - 1; i >= 0; i--) {
    const c = text[i]
    if (c === ')' || c === ']' || c === '}') depth++
    else if (c === '(' || c === '[' || c === '{') {
      if (depth === 0) return i + 1
      depth--
    } else if (depth === 0) {
      if (c === ';' || c === ',') return i + 1
      if (text.startsWith('=>', i - 1)) return i + 1
      if (/\breturn$/.test(text.slice(Math.max(0, i - 6), i + 1))) return i + 1
    }
  }
  return 0
}

/** Where an expression starting at `start` ends: an unmatched closer, or `;`/`,` at its depth. */
function expressionEnd(text: string, start: number): number {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return i
      depth--
    } else if (depth === 0 && (c === ';' || c === ',')) return i
  }
  return text.length
}

/**
 * Whether a `refetchInterval` function turns polling off on a branch keyed on in-flight work
 * without bounding that work's age in the same condition.
 */
function pollsInFlightWorkUnbounded(fn: string): boolean {
  const unbounded = (condition: string) =>
    IN_FLIGHT.test(condition) && !(AGE_DIFFERENCE.test(condition) && COMPARISON.test(condition))

  for (let q = fn.indexOf('?'); q !== -1; q = fn.indexOf('?', q + 1)) {
    if (fn[q + 1] === '.' || fn[q + 1] === '?' || fn[q - 1] === '?') continue
    const condition = fn.slice(expressionStart(fn, q), q)
    const branches = fn.slice(q + 1, expressionEnd(fn, q + 1))
    if (/\bfalse\b/.test(branches) && unbounded(condition)) return true
  }

  const ifStatement = /\bif\s*\(/g
  for (let m = ifStatement.exec(fn); m !== null; m = ifStatement.exec(fn)) {
    const open = m.index + m[0].length - 1
    const condition = matchBalanced(fn, open, '(', ')')
    if (!unbounded(condition)) continue
    const rest = fn.slice(open + condition.length)
    if (/\breturn\s+false\b/.test(rest)) return true
  }
  return false
}

/**
 * A cheap superset of every pattern below, so most files skip the scan. It names the package
 * itself, not only the hooks: a file that only invalidates through `useQueryClient` still writes
 * query keys. `useQueries` is listed before `useQuery` (and `useSuspenseQueries` before
 * `useSuspenseQuery`): the alternation is ordered, and the trailing `\b` would reject the `s`.
 */
const SCAN_GATE =
  /\buse(Queries|Query|InfiniteQuery|SuspenseQueries|SuspenseQuery|Mutation)\b|[kK]eys\s*[:=]|\brefetch(Interval|OnMount|OnWindowFocus)\b|\bisLoadingError\b|@tanstack\/react-query/
/** The hooks that own a cache entry or a mutation; only the query-hook layers call them. */
const QUERY_LAYER_HOOKS = new Set([
  'useQuery',
  'useQueries',
  'useInfiniteQuery',
  'useSuspenseQuery',
  'useSuspenseQueries',
  'useSuspenseInfiniteQuery',
  'useMutation',
])
const REACT_QUERY_IMPORT =
  /\bimport\s+(type\s+)?\{([^}]*)\}\s*from\s*['"]@tanstack\/react-query['"]/g
/** Where `isLoadingError` may still be read: the helpers that replace it. */
const QUERY_ERROR_HELPERS = 'apps/sim/lib/api/client/'
const KEYS_FACTORY = /\b(?:export\s+)?const\s+\w*[kK]eys\s*[:=][^=]*?=?\s*\{/g

const PARALLEL_QUERY_HOOKS = new Set(['useQueries', 'useSuspenseQueries'])

/** The name of a workspace roster: `workspaces`, `orgWorkspaces`, `workspaceIds`, `workspaceList`. */
const WORKSPACE_LIST_NAME = /workspace(?:s|Ids|List)$/i

/** Every value an expression can take through a default or a condition: `a ?? b`, `on ? a : b`. */
function outcomes(node: Node | undefined): Node[] {
  const current = node ? unwrap(node) : undefined
  if (!current) return []
  if (
    current.type === 'LogicalExpression' &&
    (current.operator === '??' || current.operator === '||')
  )
    return [...outcomes(current.left as Node), ...outcomes(current.right as Node)]
  if (current.type === 'ConditionalExpression')
    return [...outcomes(current.consequent as Node), ...outcomes(current.alternate as Node)]
  return [current]
}

/** The lists a method chain can start from: `orgWorkspaces` for `orgWorkspaces.filter(…).map(…)`. */
function listNames(node: Node | undefined): string[] {
  return outcomes(node).flatMap((current) => {
    if (current.type === 'Identifier') return [current.name as string]
    if (isMemberExpression(current)) {
      const name = boundName(current)
      return name ? [name] : []
    }
    if (!isCallExpression(current)) return []
    const callee = unwrap(current.callee as Node)
    return callee && isMemberExpression(callee) ? listNames(callee.object as Node) : []
  })
}

/** `useQueries({ queries: workspaces.map(…) })`: one request per workspace on every mount. */
function findWorkspaceQueryFanouts(program: Node): Array<{ line: number; hook: string }> {
  const fanouts: Array<{ line: number; hook: string }> = []
  walk(program, (node) => {
    if (!isCallExpression(node)) return
    const hook = boundName(unwrap(node.callee as Node) as Node)
    if (!hook || !PARALLEL_QUERY_HOOKS.has(hook)) return
    const options = unwrap((node.arguments as Node[])[0])
    if (options?.type !== 'ObjectExpression') return
    const queries = (options.properties as Node[]).find(
      (property) => property.type === 'ObjectProperty' && propertyKeyName(property) === 'queries'
    )
    const fanout = outcomes(queries?.value as Node | undefined).some((mapped) => {
      if (!isCallExpression(mapped)) return false
      const callee = unwrap(mapped.callee as Node)
      if (!callee || !isMemberExpression(callee)) return false
      const method = boundName(callee)
      if (method !== 'map' && method !== 'flatMap') return false
      return listNames(callee.object as Node).some((name) => WORKSPACE_LIST_NAME.test(name))
    })
    if (fanout) fanouts.push({ line: lineOf(node), hook })
  })
  return fanouts
}

/**
 * Identifiers that are part of the queryFn machinery (not fetch params) and
 * must never be flagged as drift even though they appear in the call.
 */
const QUERYFN_NOISE = new Set([
  'signal',
  'pageParam',
  'meta',
  'queryKey',
  'direction',
  'client',
  'true',
  'false',
  'null',
  'undefined',
])

/**
 * Extracts the value slice of `key: ...` from an options object, reading up to
 * the property-terminating top-level comma. Nested brackets (arrays, calls, and
 * arrow-function bodies including their own param parens) are skipped via depth
 * tracking, so this correctly returns the whole `({ signal }) => fetchX(...)`
 * arrow for `queryFn`, not just its parameter list.
 */
function extractOptionValue(obj: string, key: string): string | null {
  const re = new RegExp(`\\b${key}\\s*:`, 'g')
  const m = re.exec(obj)
  if (!m) return null
  let i = m.index + m[0].length
  while (i < obj.length && /\s/.test(obj[i])) i++
  let depth = 0
  let inStr: string | null = null
  let j = i
  for (; j < obj.length; j++) {
    const c = obj[j]
    const prev = obj[j - 1]
    if (inStr) {
      if (c === inStr && prev !== '\\') inStr = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      inStr = c
      continue
    }
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) break
      depth--
    } else if (c === ',' && depth === 0) break
  }
  return obj.slice(i, j)
}

/**
 * "key/fetch-arg drift": an identifier the queryFn forwards into the fetch
 * (the args of the first call expression inside the queryFn body) that does NOT
 * textually appear in the queryKey. Conservative — only fires when both the
 * queryKey and an inline-arrow queryFn with a recognizable call are present, and
 * only for bare identifiers (optionally `x as T` / `x!`), never member access,
 * literals, or queryFn machinery (signal/pageParam/etc.).
 */
function findKeyFetchArgDrift(obj: string): string[] {
  const keyExpr = extractOptionValue(obj, 'queryKey')
  const fnExpr = extractOptionValue(obj, 'queryFn')
  if (!keyExpr || !fnExpr) return []

  // Drop the arrow prefix (`async`, `(params) =>`, optional `{ return`) so the
  // search begins at the queryFn body, then locate the first call expression and
  // balance its argument list.
  const bodyStart = /=>\s*(?:\{\s*(?:return\s+)?)?/.exec(fnExpr)
  const body = bodyStart ? fnExpr.slice(bodyStart.index + bodyStart[0].length) : fnExpr
  const call = /(?:await\s+)?([A-Za-z_$][\w$.]*)\s*\(/.exec(body)
  if (!call) return []
  const callee = call[1]
  const openParen = call.index + call[0].length - 1
  const argList = matchBalanced(body, openParen, '(', ')')

  // Split top-level args.
  const args: string[] = []
  let depth = 0
  let cur = ''
  for (let i = 1; i < argList.length - 1; i++) {
    const c = argList[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    if (c === ',' && depth === 0) {
      args.push(cur)
      cur = ''
    } else cur += c
  }
  if (cur.trim()) args.push(cur)

  // `requestJson(contract, ...)` / `ensureQueryData(contract, ...)` etc. take the
  // contract constant as their first arg — that is module-level config, never a
  // per-hook identifier, so drop it before checking.
  const dropsFirstArg = /(?:^|\.)(requestJson|requestText|ensureQueryData|fetchQuery)$/.test(callee)
  const checkArgs = dropsFirstArg ? args.slice(1) : args

  const drifted: string[] = []
  for (const raw of checkArgs) {
    const id = raw
      .trim()
      .replace(/\s+as\s+[\w$.<>[\]| ]+$/, '')
      .replace(/!+$/, '')
      .trim()
    // Only bare identifiers; skip member access, calls, literals, destructures, spreads.
    if (!/^[A-Za-z_$][\w$]*$/.test(id)) continue
    if (QUERYFN_NOISE.has(id)) continue
    // Skip module-level constants (contracts/config), which are camelCase config
    // ending in `Contract`, PascalCase, or SCREAMING_SNAKE — never hook params.
    if (/Contract$/.test(id) || /^[A-Z]/.test(id) || /^[A-Z0-9_]+$/.test(id)) continue
    // Present in the key (as a whole word) → no drift.
    const inKey = new RegExp(`\\b${id}\\b`).test(keyExpr)
    if (!inKey && !drifted.includes(id)) drifted.push(id)
  }
  return drifted
}

export function scanFile(rel: string, content: string): Violation[] {
  if (!SCAN_GATE.test(content)) return []
  const lines = content.split('\n')
  const violations: Violation[] = []
  const add = (index: number, category: Category, snippet: string) => {
    const line = lineAt(content, index)
    if (hasAllow(lines, line)) return
    violations.push({ file: rel, line, category, message: SUGGESTION[category], snippet })
  }

  // 1 & 2: query call objects — staleTime + queryFn signal
  QUERY_CALL.lastIndex = 0
  let m: RegExpExecArray | null = QUERY_CALL.exec(content)
  for (; m !== null; m = QUERY_CALL.exec(content)) {
    const parenStart = m.index + m[0].length - 1
    const arg = matchBalanced(content, parenStart, '(', ')')
    // Only inspect the literal options object form `useQuery({ ... })`.
    const braceRel = arg.indexOf('{')
    if (braceRel === -1) continue
    const obj = matchBalanced(arg, braceRel, '{', '}')
    // Accept both `staleTime: ...` and the shorthand `staleTime,`; skip objects that spread options (...opts).
    if (!/\bstaleTime\b/.test(obj) && !/\.\.\.\w/.test(obj)) {
      add(m.index, 'missing-stale-time', `${m[1]}({ ... }) without staleTime`)
    }
    const staleTimeValue = extractOptionValue(obj, 'staleTime')
    if (staleTimeValue !== null && !isNamedStaleTime(staleTimeValue)) {
      add(
        m.index,
        'stale-time-literal',
        `${m[1]} staleTime is the literal ${staleTimeValue.trim()}`
      )
    }
    if (QUERYFN_PRESENT.test(obj) && QUERYFN_NOARG.test(obj)) {
      add(m.index, 'queryfn-no-signal', `${m[1]} queryFn takes no args`)
    }
    for (const id of findKeyFetchArgDrift(obj)) {
      add(
        m.index,
        'key-fetch-arg-drift',
        `${m[1]}: '${id}' passed to fetch but absent from queryKey`
      )
    }
  }

  // 2b: useQueries — same checks, applied to each entry of its `queries` array
  USE_QUERIES_CALL.lastIndex = 0
  let q: RegExpExecArray | null = USE_QUERIES_CALL.exec(content)
  for (; q !== null; q = USE_QUERIES_CALL.exec(content)) {
    const parenStart = q.index + q[0].length - 1
    const arg = matchBalanced(content, parenStart, '(', ')')
    const braceRel = arg.indexOf('{')
    if (braceRel === -1) continue
    const wrapper = matchBalanced(arg, braceRel, '{', '}')
    const queriesValue = extractOptionValue(wrapper, 'queries')
    if (queriesValue === null) continue

    for (const entry of splitObjectLiterals(queriesValue)) {
      if (/\.\.\.\w/.test(entry)) continue
      if (!/\bstaleTime\b/.test(entry)) {
        add(q.index, 'missing-stale-time', 'useQueries entry without staleTime')
      }
      const entryStaleTime = extractOptionValue(entry, 'staleTime')
      if (entryStaleTime !== null && !isNamedStaleTime(entryStaleTime)) {
        add(
          q.index,
          'stale-time-literal',
          `useQueries entry staleTime is the literal ${entryStaleTime.trim()}`
        )
      }
      if (QUERYFN_PRESENT.test(entry) && QUERYFN_NOARG.test(entry)) {
        add(q.index, 'queryfn-no-signal', 'useQueries entry queryFn takes no args')
      }
      for (const id of findKeyFetchArgDrift(entry)) {
        add(
          q.index,
          'key-fetch-arg-drift',
          `useQueries: '${id}' passed to fetch but absent from queryKey`
        )
      }
    }
  }

  // 3: inline query keys
  for (let i = 0; i < lines.length; i++) {
    if (INLINE_KEY.test(lines[i])) {
      const line = i + 1
      if (!hasAllow(lines, line)) {
        violations.push({
          file: rel,
          line,
          category: 'inline-query-key',
          message: SUGGESTION['inline-query-key'],
          snippet: lines[i].trim(),
        })
      }
    }
  }

  // 6: a status-keyed refetchInterval needs a terminal bound
  REFETCH_INTERVAL.lastIndex = 0
  let r: RegExpExecArray | null = REFETCH_INTERVAL.exec(content)
  for (; r !== null; r = REFETCH_INTERVAL.exec(content)) {
    const value = extractOptionValue(content.slice(r.index), 'refetchInterval')?.trim() ?? ''
    if (!ARROW_FUNCTION.test(value) || !pollsInFlightWorkUnbounded(value)) continue
    add(r.index, 'unbounded-status-poll', 'refetchInterval polls in-flight work with no age bound')
  }

  // 7: refetches that bypass staleTime
  for (let i = 0; i < lines.length; i++) {
    const eager = EAGER_REFETCH.exec(lines[i])
    if (eager && !hasAllow(lines, i + 1)) {
      violations.push({
        file: rel,
        line: i + 1,
        category: 'eager-refetch',
        message: SUGGESTION['eager-refetch'],
        snippet: lines[i].trim(),
      })
    }
  }

  // 8: query and mutation hooks are called only from the query-hook layers
  if (!QUERY_HOOKS_PATH.test(rel) && !rel.startsWith('apps/sim/scripts/')) {
    for (const match of content.matchAll(REACT_QUERY_IMPORT)) {
      if (match[1]) continue
      for (const specifier of match[2].split(',')) {
        // `type useQuery` keeps its prefix, so it never names a hook.
        const imported = specifier.trim().split(/\s+as\s+/)[0]
        if (QUERY_LAYER_HOOKS.has(imported)) {
          add(match.index, 'query-hook-location', `${imported} imported outside the query layer`)
        }
      }
    }
  }

  // 9: a failed read is judged by the shared helpers, not isLoadingError
  if (!rel.startsWith(QUERY_ERROR_HELPERS)) {
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i].trim()
      if (text.startsWith('//') || text.startsWith('*') || text.startsWith('/*')) continue
      if (/\bisLoadingError\b/.test(lines[i]) && !hasAllow(lines, i + 1)) {
        violations.push({
          file: rel,
          line: i + 1,
          category: 'loading-error-flag',
          message: SUGGESTION['loading-error-flag'],
          snippet: text,
        })
      }
    }
  }

  // 10: one request per workspace
  if (/\buse(?:Suspense)?Queries\b/.test(content)) {
    for (const { line, hook } of findWorkspaceQueryFanouts(parseSource(rel, content))) {
      if (hasAllow(lines, line)) continue
      violations.push({
        file: rel,
        line,
        category: 'workspace-query-fanout',
        message: SUGGESTION['workspace-query-fanout'],
        snippet: `${hook}({ queries: <workspaces>.map(…) })`,
      })
    }
  }

  // 4: key factory must have an `all` root (query-hook layers only)
  if (QUERY_HOOKS_PATH.test(rel)) {
    KEYS_FACTORY.lastIndex = 0
    let k: RegExpExecArray | null = KEYS_FACTORY.exec(content)
    for (; k !== null; k = KEYS_FACTORY.exec(content)) {
      const braceIdx = content.indexOf('{', k.index)
      if (braceIdx === -1) continue
      const obj = matchBalanced(content, braceIdx, '{', '}')
      if (!/\ball\s*:/.test(obj)) {
        add(k.index, 'key-factory-no-root', 'key factory missing `all` root key')
      }
    }
  }

  return violations
}

async function main() {
  const files = await listSources(APP_DIR)
  const all: Violation[] = []
  for (const file of files) {
    const rel = path.relative(ROOT, file)
    const content = await readFile(file, 'utf8')
    all.push(...scanFile(rel, content))
  }

  console.log(`React Query pattern audit — scanned ${files.length} files`)
  if (all.length > 0) {
    console.error(`\n✗ ${all.length} violation(s):\n`)
    for (const v of all) {
      console.error(`  ${v.file}:${v.line}  [${v.category}]`)
      console.error(`    ${v.snippet}`)
      console.error(`    → ${v.message}\n`)
    }
    process.exit(1)
  }
  console.log('\n✓ React Query pattern audit passed.')
  process.exit(0)
}

if (import.meta.main) main()
