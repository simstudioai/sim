#!/usr/bin/env bun
/**
 * Guards new Drizzle migrations against deploy-window downtime.
 *
 * During a deploy the previously-deployed app code keeps serving against the
 * freshly-migrated schema (blue/green keeps both versions live). A migration
 * that is backward-incompatible with that older code — drops a column it still
 * reads, renames, adds a NOT NULL its inserts don't populate — throws until the
 * new code takes over. The fix is the expand/contract discipline: additive now,
 * destructive only after the dependent code is gone.
 *
 * This lint is the deterministic half of that guard (the `/db-migrate` skill is
 * the judgment half). It classifies every statement in migrations added on this
 * branch:
 *   - HARD ERROR: ops that are essentially never one-deploy-safe. Rewrite them.
 *   - ANNOTATE:   legitimate contract-phase ops. Acknowledge each with a
 *                 `-- migration-safe: <reason>` comment on the preceding line(s),
 *                 only after confirming the dependent code already shipped out.
 *   - WARN:       data backfills — surfaced for review, never block.
 *
 * A `COMMIT;` breakpoint (see packages/db/scripts/migrate.ts) also makes its migration, and every
 * later one in the set, replay from the top after a failed run, so their statements must run twice
 * (`not-replay-safe`, a hard error). Files are read in filename order, the order drizzle applies them.
 * Only the checked files count: a COMMIT already on the base ref is not seen, so two migrations
 * merged in separate PRs meet in the release check against main.
 *
 * Against a base ref it also guards the migration history, which drizzle trusts without checking:
 *   - Every entry of `meta/_journal.json` has a `when` above the one before it, a tag that starts
 *     with its idx, and every file has an entry. drizzle applies a migration only when its `when` is
 *     above the newest applied one, so an entry that lands below it is skipped forever on an
 *     existing database while a fresh one runs it.
 *   - A migration the base already journals is applied somewhere and drizzle never compares its
 *     hash, so editing or deleting it, or its journal entry, only changes fresh databases.
 *
 * Scope is new migration files only (git diff vs base); the existing corpus is
 * grandfathered. Usage:
 *   bun run scripts/check-migrations-safety.ts [baseRef]   # base defaults to origin/staging
 *   bun run scripts/check-migrations-safety.ts <baseRef> --base-may-have-moved
 *     # a pull request's merge commit, which a re-run checks out again after the base moved on
 *   bun run scripts/check-migrations-safety.ts --all          # whole corpus
 *   bun run scripts/check-migrations-safety.ts --dir <path>   # a directory
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dir, '..')
const MIGRATIONS_DIR = 'packages/db/migrations'
const ANNOTATION_PREFIX = '-- migration-safe:'
const JOURNAL = `${MIGRATIONS_DIR}/meta/_journal.json`
/**
 * A file no journal entry names never runs. This one was committed without its entry (the journal's
 * 0091 is another file) and has never run anywhere, so deleting it is the only change it may take.
 */
const UNJOURNALED_FILES = new Set(['0091_backfill_user_stats.sql'])

type Tier = 'error' | 'warn'

interface Finding {
  line: number
  statement: string
  tier: Tier
  rule: string
  message: string
}

interface Statement {
  sql: string
  startLine: number
}

/** One SQL identifier, quoted or not. */
const IDENTIFIER = String.raw`(?:"[^"]+"|[\w$]+)`
/** A table reference: `table` or `schema.table`. */
const TABLE_NAME = String.raw`(${IDENTIFIER}(?:\.${IDENTIFIER})?)`

/**
 * The identifiers of a dotted name as PostgreSQL resolves them: a quoted identifier keeps its
 * case, an unquoted one folds to lower case.
 */
function identifiers(raw: string): string[] {
  return (raw.match(/"[^"]+"|[\w$]+/g) ?? []).map((part) =>
    part.startsWith('"') ? part.slice(1, -1) : part.toLowerCase()
  )
}

/** `schema.table` for a table reference; an unqualified table is in `public`. */
function qualifiedName(raw: string): string {
  const parts = identifiers(raw)
  return parts.length > 1 ? parts.slice(-2).join('.') : `public.${parts[0] ?? ''}`
}

/**
 * The statement with string literals and comments blanked, so only executable SQL is matched.
 * An escape string (`E'…'`) is read with its backslash escapes, so `\'` does not end it early.
 * A dollar-quoted body stays only where it runs, after `DO` or a function's `AS`, and a literal
 * stays where `EXECUTE` runs it as dynamic SQL, each with its own literals blanked in turn. Every
 * other literal is data. Dynamic SQL assembled by concatenation or `format()` is not followed.
 */
function executableSql(sql: string): string {
  return sql.replace(
    /\$(\w*)\$([\s\S]*?)\$\1\$|(?<![\w$])[Ee]'((?:[^'\\]|\\[\s\S]|'')*)'|'((?:[^']|'')*)'|--[^\n]*|\/\*[\s\S]*?\*\//g,
    (
      _match: string,
      tag: string | undefined,
      body: string | undefined,
      escaped: string | undefined,
      plain: string | undefined,
      offset: number
    ) => {
      const before = sql.slice(0, offset)
      if (body !== undefined) {
        const runs = /\b(?:DO|AS)\s*$|\bDO\s+LANGUAGE\s+\w+\s*$/i.test(before)
        return runs ? `$${tag}$${executableSql(body)}$${tag}$` : ' '
      }
      if (!/\bEXECUTE\s*$/i.test(before)) return ' '
      if (escaped !== undefined) return ` ${executableSql(escaped.replace(/\\(.)/g, '$1'))} `
      if (plain !== undefined) return ` ${executableSql(plain.replace(/''/g, "'"))} `
      return ' '
    }
  )
}

/**
 * Statements that depend on who owns a table. Production keeps older tables owned by a
 * different role than the one that runs migrations, while every table in CI and staging belongs
 * to the migrator, so these pass everywhere but production. `newTables` holds the tables this
 * migration certainly creates (`CREATE TABLE` without `IF NOT EXISTS`), which the migrator owns.
 */
function ownershipMatches(sql: string, newTables: Set<string>): RawMatch[] {
  const s = executableSql(sql).replace(/\s+/g, ' ')
  const matches: RawMatch[] = []
  for (const ownedBy of s.matchAll(/\b(?:CREATE|ALTER) SEQUENCE\b[^;]*?\bOWNED BY ([^\s;]+)/gi)) {
    if (/^NONE$/i.test(ownedBy[1])) continue
    const table = identifiers(ownedBy[1]).slice(0, -1)
    const owner = table.length > 1 ? table.slice(-2).join('.') : `public.${table[0] ?? ''}`
    if (newTables.has(owner)) continue
    matches.push({
      kind: 'error',
      rule: 'sequence-owned-by-existing-table',
      message:
        'OWNED BY needs the sequence and its table to share an owner, and an existing table may belong to a different role than the one that created the sequence. Leave the sequence unowned, or link it only to a table this migration creates.',
    })
  }
  if (/\bOWNER TO\b/i.test(s)) {
    matches.push({
      kind: 'error',
      rule: 'owner-to',
      message:
        'Owner roles differ between environments, so OWNER TO is not portable. Ownership changes belong to an operator, not a migration.',
    })
  }
  return matches
}

/**
 * Split SQL into statements with their 1-based start line, respecting line
 * comments (`--`), block comments, and single-quoted strings so a `;` inside
 * any of them does not terminate a statement.
 */
function parseStatements(content: string): Statement[] {
  const statements: Statement[] = []
  let buf = ''
  let startOffset = -1
  let inLine = false
  let inBlock = false
  let inStr = false
  let dollarTag: string | null = null

  const lineAt = (offset: number): number => {
    let line = 1
    for (let i = 0; i < offset; i++) if (content[i] === '\n') line++
    return line
  }
  const flush = () => {
    const sql = buf.trim()
    if (sql.length > 0 && startOffset >= 0) statements.push({ sql, startLine: lineAt(startOffset) })
    buf = ''
    startOffset = -1
  }

  for (let i = 0; i < content.length; i++) {
    const c = content[i]
    const next = content[i + 1]

    if (inLine) {
      if (c === '\n') inLine = false
      continue
    }
    if (inBlock) {
      if (c === '*' && next === '/') {
        inBlock = false
        i++
      }
      continue
    }
    if (inStr) {
      buf += c
      if (c === "'") {
        if (next === "'") {
          buf += "'"
          i++
        } else {
          inStr = false
        }
      }
      continue
    }
    if (dollarTag) {
      if (c === '$' && content.startsWith(dollarTag, i)) {
        buf += dollarTag
        i += dollarTag.length - 1
        dollarTag = null
      } else {
        buf += c
      }
      continue
    }
    if (c === '$') {
      const tag = /^\$[A-Za-z_]*\$/.exec(content.slice(i))?.[0]
      if (tag) {
        if (startOffset < 0) startOffset = i
        dollarTag = tag
        buf += tag
        i += tag.length - 1
        continue
      }
    }
    if (c === '-' && next === '-') {
      inLine = true
      i++
      continue
    }
    if (c === '/' && next === '*') {
      inBlock = true
      i++
      continue
    }
    if (c === "'") {
      inStr = true
      if (startOffset < 0) startOffset = i
      buf += c
      continue
    }
    if (c === ';') {
      flush()
      continue
    }
    if (startOffset < 0 && !/\s/.test(c)) startOffset = i
    buf += c
  }
  flush()
  return statements
}

/**
 * Mirror of the api-validation annotation reader, for `--` SQL comments:
 * scans up to three consecutive non-empty preceding lines for the prefix.
 * `allowed` when a non-empty reason follows; `missingReason` flags a dangling
 * annotation so it fails rather than silently passing.
 */
function readAnnotation(
  lines: string[],
  startLine: number
): { allowed: boolean; missingReason: boolean } {
  let inspected = 0
  for (let i = startLine - 2; i >= 0 && inspected < 3; i--) {
    const trimmed = lines[i]?.trim() ?? ''
    if (trimmed.length === 0) continue
    inspected++
    if (!trimmed.startsWith('--')) return { allowed: false, missingReason: false }
    const idx = trimmed.indexOf(ANNOTATION_PREFIX)
    if (idx === -1) continue
    const reason = trimmed.slice(idx + ANNOTATION_PREFIX.length).trim()
    if (reason.length === 0) return { allowed: false, missingReason: true }
    return { allowed: true, missingReason: false }
  }
  return { allowed: false, missingReason: false }
}

interface RawMatch {
  kind: 'error' | 'annotate' | 'warn'
  rule: string
  message: string
  /** For `annotate`: when to acknowledge it, in place of the contract-phase guidance. */
  guidance?: string
}

/**
 * A column definition that fills every existing row, so adding it rewrites the table under ACCESS
 * EXCLUSIVE: a volatile default, a serial or identity column, or a stored generated column. A
 * constant or stable default (`now()`) is stored once in the catalog and rewrites nothing.
 */
const REWRITING_COLUMN =
  /\b(?:gen_random_uuid|gen_random_bytes|uuid_generate_v(?:1mc|[14])|uuidv[47]|random|clock_timestamp|timeofday|nextval) ?\(|\b(?:small|big)?serial[248]?\b|\bAS IDENTITY\b|\bGENERATED ALWAYS AS ?\((?![^;]*\bVIRTUAL\b)/i

/**
 * The definition of each column an `ALTER TABLE` adds, after its name and up to the next clause.
 * Quoted identifiers are blanked, so a column named like a keyword is not read as one.
 */
function addedColumns(s: string): string[] {
  return s
    .split(
      /\bADD(?: COLUMN)?\b(?! (?:CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN|EXCLUDE|GENERATED|VALUE)\b)/i
    )
    .slice(1)
    .map(
      (rest) =>
        rest
          .replace(/^ (?:IF NOT EXISTS )?(?:"[^"]*"|[\w$]+)/i, '')
          .replace(/"[^"]*"/g, '""')
          .split(
            /;|, ?(?:ADD|ALTER|DROP|RENAME|SET|VALIDATE|OWNER|ENABLE|DISABLE|INHERIT|NO|CLUSTER|REPLICA|FORCE|ATTACH|DETACH)\b/i
          )[0]
    )
}

/**
 * Classify one statement. `createdTables` holds tables created in the same
 * migration, by schema-qualified name so a same-named table in another schema
 * is not mistaken for one — ops against a brand-new table have no old rows and no live
 * traffic, so they are always safe and skipped. `sawCommit` tracks whether a
 * `COMMIT;` breakpoint preceded a CONCURRENTLY index (see migrate.ts). Only
 * executable SQL is classified, so words in literals, comments and dollar-quoted
 * data never count as operations.
 */
function classify(sql: string, createdTables: Set<string>, sawCommit: boolean): RawMatch[] {
  const s = executableSql(sql).replace(/\s+/g, ' ').trim()
  const matches: RawMatch[] = []

  const alterTable = s.match(
    new RegExp(String.raw`\bALTER TABLE (?:IF EXISTS )?(?:ONLY )?${TABLE_NAME}`, 'i')
  )
  const targetTable = alterTable ? qualifiedName(alterTable[1]) : null
  const onNewTable = targetTable !== null && createdTables.has(targetTable)

  if (/^CREATE (?:UNIQUE )?INDEX\b/i.test(s)) {
    const on = s.match(new RegExp(String.raw`\bON (?:ONLY )?${TABLE_NAME}`, 'i'))
    const indexTable = on ? qualifiedName(on[1]) : null
    const concurrent = /\bCONCURRENTLY\b/i.test(s)
    if (!(indexTable && createdTables.has(indexTable))) {
      if (!concurrent) {
        matches.push({
          kind: 'error',
          rule: 'index-not-concurrent',
          message:
            'CREATE INDEX on an existing table write-locks it for the whole build. Use CREATE INDEX CONCURRENTLY IF NOT EXISTS after a COMMIT; breakpoint (see packages/db/scripts/migrate.ts).',
        })
      } else if (!/\bIF NOT EXISTS\b/i.test(s)) {
        matches.push({
          kind: 'error',
          rule: 'concurrent-index-not-idempotent',
          message:
            'CREATE INDEX CONCURRENTLY must be IF NOT EXISTS — a failed build replays from the top and a partial INVALID index would be skipped forever.',
        })
      } else if (!sawCommit) {
        matches.push({
          kind: 'error',
          rule: 'concurrent-index-no-commit',
          message:
            'CREATE INDEX CONCURRENTLY cannot run inside the migration transaction. Precede it with a COMMIT; breakpoint and SET lock_timeout = 0 (see packages/db/scripts/migrate.ts).',
        })
      }
    }
  }

  if (
    !onNewTable &&
    /\bADD COLUMN\b/i.test(s) &&
    /\bNOT NULL\b/i.test(s) &&
    !/\bDEFAULT\b/i.test(s)
  ) {
    matches.push({
      kind: 'error',
      rule: 'add-not-null-no-default',
      message:
        'ADD COLUMN NOT NULL with no DEFAULT breaks old inserts (and fails on existing rows). Add it nullable or with a DEFAULT, backfill, then SET NOT NULL in a later migration once code populates it.',
    })
  }

  if (/\bRENAME COLUMN\b/i.test(s) || /^ALTER TABLE\b[^;]*\bRENAME TO\b/i.test(s)) {
    matches.push({
      kind: 'error',
      rule: 'rename',
      message:
        'RENAME of a column/table breaks old code reading the old name. Add the new column/table, dual-write in code, then drop the old one in a later deploy.',
    })
  }

  if (
    !onNewTable &&
    /\bADD CONSTRAINT\b/i.test(s) &&
    /\b(FOREIGN KEY|CHECK)\b/i.test(s) &&
    !/\bNOT VALID\b/i.test(s)
  ) {
    matches.push({
      kind: 'error',
      rule: 'constraint-not-valid',
      message:
        'ADD CONSTRAINT FOREIGN KEY/CHECK on an existing table locks it and rejects old writes that violate it. Add it NOT VALID, then VALIDATE CONSTRAINT in a separate step.',
    })
  }

  if (targetTable !== null && !onNewTable) {
    const columns = addedColumns(s)
    const addsIndexedConstraint = new RegExp(
      String.raw`\bADD (?:CONSTRAINT ${IDENTIFIER} )?(?:UNIQUE|PRIMARY KEY|EXCLUDE)\b(?! USING INDEX\b)`,
      'i'
    ).test(s)
    if (
      addsIndexedConstraint ||
      columns.some((column) => /\b(?:UNIQUE|PRIMARY KEY)\b/i.test(column))
    ) {
      matches.push({
        kind: 'error',
        rule: 'constraint-builds-index',
        message:
          'A UNIQUE, PRIMARY KEY or EXCLUDE constraint on an existing table builds its index under an ACCESS EXCLUSIVE lock, blocking reads and writes for the whole build. Build the unique index with CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS after a COMMIT; breakpoint, then ADD CONSTRAINT … USING INDEX (an exclusion constraint has no such form; ask for a maintenance window).',
      })
    }
    if (columns.some((column) => REWRITING_COLUMN.test(column))) {
      matches.push({
        kind: 'error',
        rule: 'add-column-rewrites-table',
        message:
          'This column fills every existing row (a volatile default such as gen_random_uuid(), a serial or identity column, or a stored generated column), so adding it rewrites the table under an ACCESS EXCLUSIVE lock. Add it nullable or with a constant default, set the default for new rows in a separate ALTER COLUMN … SET DEFAULT, and backfill in batches.',
      })
    }
  }

  if (!onNewTable) {
    if (/^DROP TABLE\b/i.test(s)) {
      matches.push({ kind: 'annotate', rule: 'drop-table', message: 'DROP TABLE' })
    }
    if (/\bDROP COLUMN\b/i.test(s)) {
      matches.push({ kind: 'annotate', rule: 'drop-column', message: 'DROP COLUMN' })
    }
    if (/\bDROP CONSTRAINT\b/i.test(s)) {
      matches.push({ kind: 'annotate', rule: 'drop-constraint', message: 'DROP CONSTRAINT' })
    }
    if (/\bDROP DEFAULT\b/i.test(s)) {
      matches.push({ kind: 'annotate', rule: 'drop-default', message: 'DROP DEFAULT' })
    }
    if (/\bSET NOT NULL\b/i.test(s)) {
      matches.push({ kind: 'annotate', rule: 'set-not-null', message: 'SET NOT NULL' })
    }
    if (/\bSET DATA TYPE\b/i.test(s) || /\bALTER COLUMN ("?[.\w]+"?) TYPE\b/i.test(s)) {
      matches.push({ kind: 'annotate', rule: 'alter-type', message: 'column type change' })
    }
  }
  if (/^DROP INDEX\b/i.test(s)) {
    if (!/\bCONCURRENTLY\b/i.test(s)) {
      matches.push({
        kind: 'error',
        rule: 'drop-index-not-concurrent',
        message:
          'Plain DROP INDEX takes an ACCESS EXCLUSIVE lock on the table for the whole drop. Use DROP INDEX CONCURRENTLY after a COMMIT; breakpoint (see packages/db/scripts/migrate.ts).',
      })
    } else if (!/\bIF EXISTS\b/i.test(s)) {
      matches.push({
        kind: 'error',
        rule: 'concurrent-drop-index-not-idempotent',
        message:
          'DROP INDEX CONCURRENTLY must be IF EXISTS — a failed run replays from the top and would abort re-dropping an already-gone index.',
      })
    } else if (!sawCommit) {
      matches.push({
        kind: 'error',
        rule: 'concurrent-drop-index-no-commit',
        message:
          'DROP INDEX CONCURRENTLY cannot run inside the migration transaction. Precede it with a COMMIT; breakpoint (see packages/db/scripts/migrate.ts).',
      })
    }
  }

  if (/^(UPDATE|DELETE)\b/i.test(s)) {
    const noWhere = !/\bWHERE\b/i.test(s)
    matches.push({
      kind: 'warn',
      rule: 'data-backfill',
      message: noWhere
        ? 'data backfill with no WHERE rewrites/locks the whole table. Confirm it is batched, idempotent, and safe under concurrent writes.'
        : 'data backfill. Confirm it is batched, idempotent, and safe under concurrent writes.',
    })
  }

  return matches
}

/**
 * A statement that fails when it runs a second time. The pattern captures the object's kind and,
 * where it has one, its name; `fix` names the form that can run twice, with `{kind}` for the kind.
 */
interface ReplayRule {
  pattern: RegExp
  fix: string
}

/** Kinds of object a migration drops and creates by name. */
const DROPPABLE =
  'FOREIGN TABLE|TABLE|TYPE|DOMAIN|SEQUENCE|SCHEMA|EXTENSION|STATISTICS|COLLATION|SERVER|VIEW|FUNCTION|PROCEDURE|AGGREGATE|TRIGGER|RULE|POLICY|PUBLICATION|CONSTRAINT'

const REPLAY_RULES: ReplayRule[] = [
  {
    pattern: new RegExp(
      String.raw`\bCREATE (?:(?:UNLOGGED|TEMP|TEMPORARY) )?(TABLE)\b(?! IF NOT EXISTS\b) ${TABLE_NAME}`,
      'gi'
    ),
    fix: 'Write CREATE TABLE IF NOT EXISTS.',
  },
  {
    pattern: new RegExp(
      String.raw`\bCREATE (?:UNIQUE )?(INDEX)\b(?!(?: CONCURRENTLY)? IF NOT EXISTS\b)(?: CONCURRENTLY)?(?: (?!ON\b)${TABLE_NAME})?`,
      'gi'
    ),
    fix: 'Write CREATE INDEX IF NOT EXISTS with a named index.',
  },
  {
    pattern: /\bADD (COLUMN)\b(?! IF NOT EXISTS\b)/gi,
    fix: 'Write ADD COLUMN IF NOT EXISTS.',
  },
  {
    pattern: new RegExp(
      String.raw`(?<=\bALTER TABLE (?:IF EXISTS )?(?:ONLY )?${IDENTIFIER}(?:\.${IDENTIFIER})? (?:[^;]*, )?)ADD (?!(?:COLUMN|CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN|EXCLUDE|IF)\b)(${IDENTIFIER})`,
      'gi'
    ),
    fix: 'Write ADD COLUMN IF NOT EXISTS.',
  },
  {
    pattern: new RegExp(String.raw`\bADD (CONSTRAINT) ${TABLE_NAME}`, 'gi'),
    fix: 'Wrap it in a DO block that adds it only IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = ... AND conrelid = ...::regclass), as migration 0541 does.',
  },
  {
    pattern: /\bADD (PRIMARY KEY|UNIQUE|CHECK|FOREIGN KEY|EXCLUDE)\b/gi,
    fix: 'Name the {kind} constraint with ADD CONSTRAINT, inside a DO block that adds it only IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = ... AND conrelid = ...::regclass).',
  },
  {
    pattern: new RegExp(String.raw`\bCREATE (TYPE|DOMAIN|POLICY|PUBLICATION) ${TABLE_NAME}`, 'gi'),
    fix: 'Wrap it in a DO block that creates it only IF NOT EXISTS in the catalog (pg_type for a type or domain, pg_policy, pg_publication).',
  },
  {
    pattern: /\bADD (VALUE)\b(?! IF NOT EXISTS\b)/gi,
    fix: 'Write ADD VALUE IF NOT EXISTS.',
  },
  {
    pattern: new RegExp(
      String.raw`\bCREATE (FOREIGN TABLE|SEQUENCE|SCHEMA|EXTENSION|STATISTICS|COLLATION|SERVER)\b(?! IF NOT EXISTS\b)(?: ${TABLE_NAME})?`,
      'gi'
    ),
    fix: 'Write CREATE {kind} IF NOT EXISTS.',
  },
  {
    pattern: new RegExp(
      String.raw`\bCREATE (MATERIALIZED VIEW)\b(?! IF NOT EXISTS\b) ${TABLE_NAME}`,
      'gi'
    ),
    fix: 'Write CREATE MATERIALIZED VIEW IF NOT EXISTS.',
  },
  {
    pattern: new RegExp(
      String.raw`(?<![\w"$])(RENAME) (?:TO|COLUMN|CONSTRAINT|ATTRIBUTE|VALUE|${IDENTIFIER} TO)\b`,
      'gi'
    ),
    fix: 'Rename only in a DO block that first checks the old name still exists (pg_constraint, to_regclass, to_regtype, ...).',
  },
  {
    pattern: new RegExp(
      String.raw`\bCREATE (FUNCTION|PROCEDURE|AGGREGATE|VIEW|RULE) ${TABLE_NAME}`,
      'gi'
    ),
    fix: 'Write CREATE OR REPLACE {kind}.',
  },
  {
    pattern: new RegExp(String.raw`\bCREATE (?:CONSTRAINT )?(TRIGGER) ${TABLE_NAME}`, 'gi'),
    fix: 'Precede it with DROP TRIGGER IF EXISTS on its table, or write CREATE OR REPLACE TRIGGER (a CONSTRAINT TRIGGER has no OR REPLACE).',
  },
  {
    pattern: new RegExp(
      String.raw`\bDROP (MATERIALIZED VIEW|${DROPPABLE}|INDEX|COLUMN)\b(?!(?: CONCURRENTLY)? IF EXISTS\b)`,
      'gi'
    ),
    fix: 'Write DROP {kind} IF EXISTS.',
  },
]

/** `DROP … IF EXISTS` of a named object, which makes a later create of that name replay-safe. */
const DROP_IF_EXISTS = new RegExp(
  String.raw`\bDROP (MATERIALIZED VIEW|${DROPPABLE}|INDEX)(?: CONCURRENTLY)? IF EXISTS ${TABLE_NAME}`,
  'gi'
)

const ALTER_TABLE = new RegExp(
  String.raw`\bALTER TABLE (?:IF EXISTS )?(?:ONLY )?${TABLE_NAME}`,
  'gi'
)
const ON_TABLE = new RegExp(String.raw`\bON ${TABLE_NAME}`, 'i')
/** The table a `CREATE RULE … AS ON <event> TO <table>` applies to; a `DROP RULE` names it after `ON`. */
const RULE_TARGET = new RegExp(String.raw`\bAS ON \w+ TO ${TABLE_NAME}`, 'i')

/**
 * The identity a `DROP … IF EXISTS` and a later create share: the object's kind and qualified name,
 * plus its table for a constraint, trigger, policy or rule, whose names are only unique per table.
 * A function, procedure or aggregate has none, since an overload drop need not match the create;
 * `OR REPLACE` is its fix.
 */
function objectKey(s: string, match: RegExpMatchArray): string | null {
  const [, rawKind, name] = match
  const kind = rawKind.toUpperCase()
  if (kind === 'FUNCTION' || kind === 'PROCEDURE' || kind === 'AGGREGATE') return null
  const at = match.index ?? 0
  const table =
    kind === 'CONSTRAINT'
      ? [...s.slice(0, at).matchAll(ALTER_TABLE)].at(-1)?.[1]
      : kind === 'TRIGGER' || kind === 'POLICY' || kind === 'RULE'
        ? (s.slice(at).match(RULE_TARGET) ?? s.slice(at).match(ON_TABLE))?.[1]
        : undefined
  return `${kind} ${qualifiedName(name)} ${table ? qualifiedName(table) : ''}`
}

/** An `IF` that opens a statement, an `ELSIF`/`ELSE` of one, or the `END IF` that closes one. */
const IF_BOUNDARY = /(?<=(?:;|\bBEGIN|\bTHEN|\bELSE|\bLOOP) )IF\b|\bELS(?:E|IF)\b|\bEND IF\b/gi
/** An `IF` or `ELSIF` whose condition is an existence check, such as `IF NOT EXISTS (SELECT …) THEN`. */
const GUARDED_IF = /^(?:ELS)?IF\b[^;]*?(?:\bEXISTS ?\(|\bto_reg\w+ ?\()[^;]*?\bTHEN\b/i
/** A `CASE … END` expression, whose `ELSE` is not an `IF` branch. */
const CASE_EXPRESSION = /\bCASE\b[^;]*?\bEND\b(?! (?:IF|CASE|LOOP)\b)/gi

/**
 * A DO block body without the `IF`/`ELSIF` branches an existence check guards, nested `IF`s
 * included. What such a branch creates is skipped when it already exists; every other branch still
 * runs, so it stays checked.
 */
function withoutGuardedBranches(body: string): string {
  const s = body.replace(CASE_EXPRESSION, ' ')
  const open: { start: number; guarded: boolean }[] = []
  const cuts: [number, number][] = []
  for (const boundary of s.matchAll(IF_BOUNDARY)) {
    const at = boundary.index ?? 0
    const word = boundary[0].toUpperCase()
    if (word === 'IF') {
      open.push({ start: at, guarded: GUARDED_IF.test(s.slice(at)) })
      continue
    }
    const branch = word === 'END IF' ? open.pop() : open.at(-1)
    if (!branch) continue
    if (branch.guarded) cuts.push([branch.start, at])
    branch.start = at
    branch.guarded = word === 'ELSIF' && GUARDED_IF.test(s.slice(at))
  }
  let kept = ''
  let from = 0
  for (const [cutStart, cutEnd] of cuts.sort(([a], [b]) => a - b)) {
    if (cutStart < from) continue
    kept += `${s.slice(from, cutStart)} `
    from = cutEnd
  }
  return kept + s.slice(from)
}

const REPLAY_REASON =
  'A COMMIT; in this migration or an earlier new one ends the migration transaction, so a failed run replays this file from the top (see packages/db/scripts/migrate.ts), and this statement fails the second time.'

/**
 * Statements that cannot run twice (see the header of packages/db/scripts/migrate.ts). A create
 * is safe when a top-level statement earlier in the same file dropped that object with `IF EXISTS`
 * (a drop inside a DO block may sit in a branch that never runs), and `dropped` collects those drops
 * as statements are read. In a DO block, a branch guarded by an existence check is
 * skipped, and an exception handler guards the whole block. A function body runs only when called,
 * so only the definition is checked.
 */
function replayMatches(sql: string, dropped: Set<string>): RawMatch[] {
  let s = executableSql(sql).replace(/\s+/g, ' ').trim()
  const inBlock = /^DO\b/i.test(s)
  if (inBlock) {
    if (/\bEXCEPTION WHEN\b/i.test(s)) return []
    s = withoutGuardedBranches(s)
  } else if (/^CREATE (?:OR REPLACE )?(?:FUNCTION|PROCEDURE)\b/i.test(s)) {
    s = s.replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, ' ')
  }
  for (const drop of inBlock ? [] : s.matchAll(DROP_IF_EXISTS)) {
    const key = objectKey(s, drop)
    if (key) dropped.add(key)
  }

  const matches: RawMatch[] = []
  for (const { pattern, fix } of REPLAY_RULES) {
    const unsafe = [...s.matchAll(pattern)].find((match) => {
      const key = match[2] === undefined ? null : objectKey(s, match)
      return key === null || !dropped.has(key)
    })
    if (!unsafe) continue
    matches.push({
      kind: 'error',
      rule: 'not-replay-safe',
      message: `${REPLAY_REASON} ${fix.replace('{kind}', unsafe[1].toUpperCase())}`,
    })
  }
  return matches
}

const ANNOTATE_GUIDANCE =
  'is a contract-phase op. Confirm the old code no longer reads/writes it (it must have shipped in an earlier deploy — not this same PR), then acknowledge with a `-- migration-safe: <reason>` comment on the line above.'

const isCommit = (sql: string) => /^COMMIT\b/i.test(sql.trim())

/** A constraint added NOT VALID, waiting for a VALIDATE in a later transaction. */
interface UnvalidatedConstraint {
  key: string | null
  transaction: number
  validated: boolean
  /** The finding to report if nothing validates it; null when annotated as deliberate. */
  finding: Finding | null
  /** The findings of the migration that added it. */
  findings: Finding[]
}

/**
 * What the checked migrations share, read in the order drizzle applies them. drizzle runs a batch in
 * one transaction until a `COMMIT;`, after which every statement commits on its own until an explicit
 * `BEGIN;`. `transaction` numbers the transaction the current statement runs in.
 */
interface RunState {
  /** Whether a COMMIT; in an earlier checked migration ended the batch transaction. */
  committed: boolean
  inTransaction: boolean
  transaction: number
  /** Enum labels added by ALTER TYPE … ADD VALUE in the still-open transaction. */
  uncommittedLabels: Set<string>
  constraints: UnvalidatedConstraint[]
}

function newRunState(): RunState {
  return {
    committed: false,
    inTransaction: true,
    transaction: 0,
    uncommittedLabels: new Set(),
    constraints: [],
  }
}

const ADDED_LABEL =
  /\bALTER\s+TYPE\s[^;]*?\bADD\s+VALUE\s+(?:IF\s+NOT\s+EXISTS\s+)?'((?:[^']|'')*)'/gi
/** A literal compared as text, which never casts it to the enum. */
const TEXT_CONTEXT_BEFORE =
  /::\s*(?:text|varchar|character varying)\s*(?:=|<>|!=|IN\s*\((?:\s*'(?:[^']|'')*'\s*,)*)\s*$/i
const TEXT_CONTEXT_AFTER = /^\s*::\s*(?:text|varchar|character varying)\b(?!\s*::)/i

/**
 * Enum labels this statement uses that were added earlier in its still-open transaction. PostgreSQL
 * refuses a label until the `ADD VALUE` that created it commits ("unsafe use of new value"), so the
 * whole batch fails on deploy. Only the literal is matched, so one compared as text is allowed.
 */
function uncommittedLabelUses(sql: string, labels: Set<string>): string[] {
  if (labels.size === 0 || /^(?:ALTER|CREATE) TYPE\b/i.test(sql.trim())) return []
  const used = new Set<string>()
  for (const literal of sql.matchAll(/'((?:[^']|'')*)'/g)) {
    const label = literal[1].replace(/''/g, "'")
    if (!labels.has(label)) continue
    const at = literal.index ?? 0
    const before = sql.slice(0, at)
    const after = sql.slice(at + literal[0].length)
    if (TEXT_CONTEXT_BEFORE.test(before) || TEXT_CONTEXT_AFTER.test(after)) continue
    used.add(label)
  }
  return [...used]
}

const NOT_VALID_CONSTRAINT = new RegExp(
  String.raw`\bADD (?:CONSTRAINT (${IDENTIFIER}) )?(?:FOREIGN KEY|CHECK)\b[^;]*?\bNOT VALID\b`,
  'gi'
)
const VALIDATE_CONSTRAINT = new RegExp(String.raw`\bVALIDATE CONSTRAINT (${IDENTIFIER})`, 'gi')

/** The qualified table of the `ALTER TABLE` before `at`, or '' when there is none. */
function alteredTable(s: string, at: number): string {
  const table = [...s.slice(0, at).matchAll(ALTER_TABLE)].at(-1)?.[1]
  return table ? qualifiedName(table) : ''
}

/** A constraint's identity: its table and name. */
function constraintKey(table: string, name: string | undefined): string | null {
  return name ? `${table}\u0000${identifiers(name)[0] ?? ''}` : null
}

const UNVALIDATED_MESSAGE =
  "A constraint added NOT VALID is never checked against existing rows, and no later statement in these migrations validates it, so it stays unvalidated on every database. Run ALTER TABLE … VALIDATE CONSTRAINT … in a later transaction: after a COMMIT; breakpoint, as 0548 does (a VALIDATE in the transaction that added it holds the ADD's lock for the whole scan)."
const UNVALIDATED_GUIDANCE =
  'If existing rows must be repaired first, acknowledge with a `-- migration-safe: <reason>` comment on the line above that says what validates it and when.'

/** The finding a match produces, or null when an annotation acknowledges it. */
function toFinding(
  match: RawMatch,
  lines: string[],
  sql: string,
  startLine: number
): Finding | null {
  if (match.kind !== 'annotate') {
    return {
      line: startLine,
      statement: sql,
      tier: match.kind,
      rule: match.rule,
      message: match.message,
    }
  }
  const ann = readAnnotation(lines, startLine)
  if (ann.allowed) return null
  return {
    line: startLine,
    statement: sql,
    tier: 'error',
    rule: match.rule,
    message: ann.missingReason
      ? `${match.message}: \`-- migration-safe:\` annotation has no reason. Give it a real justification.`
      : `${match.message} ${match.guidance ?? ANNOTATE_GUIDANCE}`,
  }
}

/**
 * Lint a single migration's SQL, advancing `state` past it. drizzle journals a migration only after
 * its last statement, so a COMMIT; also commits the statements above it, and the whole file replays.
 * A NOT VALID constraint is reported by {@link unvalidatedConstraints} once every migration is read,
 * since a later one may validate it.
 */
function lintSql(content: string, state: RunState): Finding[] {
  const lines = content.split('\n')
  const statements = parseStatements(content)
  const createdTables = new Set<string>()
  const newTables = new Set<string>()
  for (const { sql } of statements) {
    const m = sql.match(new RegExp(`^CREATE TABLE (IF NOT EXISTS )?${TABLE_NAME}`, 'i'))
    if (!m) continue
    createdTables.add(qualifiedName(m[2]))
    if (!m[1]) newTables.add(qualifiedName(m[2]))
  }

  const findings: Finding[] = []
  const committed = state.committed || statements.some(({ sql }) => isCommit(sql))
  const dropped = new Set<string>()
  let sawCommit = false
  for (const { sql, startLine } of statements) {
    const s = executableSql(sql).replace(/\s+/g, ' ').trim()
    if (isCommit(sql)) {
      state.inTransaction = false
      state.uncommittedLabels.clear()
      state.transaction++
    } else if (!state.inTransaction && /^(?:BEGIN|START TRANSACTION)\b/i.test(s)) {
      state.inTransaction = true
      state.transaction++
    } else if (!state.inTransaction) {
      state.transaction++
    }

    const matches = [
      ...classify(sql, createdTables, sawCommit),
      ...ownershipMatches(sql, newTables),
      ...(committed ? replayMatches(sql, dropped) : []),
    ]
    for (const label of uncommittedLabelUses(sql, state.uncommittedLabels)) {
      matches.push({
        kind: 'annotate',
        rule: 'enum-value-used-before-commit',
        message: `Enum value '${label}' is used in the transaction that adds it, which PostgreSQL refuses until the ADD VALUE commits, failing the whole deploy. Put a COMMIT; breakpoint between the ALTER TYPE … ADD VALUE and its first use.`,
        guidance:
          'If the literal never reaches the enum (a text column, or an enum type created in this transaction), acknowledge with a `-- migration-safe: <reason>` comment on the line above.',
      })
    }
    for (const match of matches) {
      const finding = toFinding(match, lines, sql, startLine)
      if (finding) findings.push(finding)
    }

    for (const validate of s.matchAll(VALIDATE_CONSTRAINT)) {
      const key = constraintKey(alteredTable(s, validate.index ?? 0), validate[1])
      for (const constraint of state.constraints) {
        if (constraint.key === key && constraint.transaction !== state.transaction) {
          constraint.validated = true
        }
      }
    }
    for (const added of s.matchAll(NOT_VALID_CONSTRAINT)) {
      const table = alteredTable(s, added.index ?? 0)
      if (createdTables.has(table)) continue
      const key = constraintKey(table, added[1])
      state.constraints.push({
        key,
        transaction: state.transaction,
        validated: false,
        finding: toFinding(
          {
            kind: 'annotate',
            rule: 'constraint-never-validated',
            message: UNVALIDATED_MESSAGE,
            guidance: UNVALIDATED_GUIDANCE,
          },
          lines,
          sql,
          startLine
        ),
        findings,
      })
    }
    if (state.inTransaction && /\bALTER TYPE\b[^;]*\bADD VALUE\b/i.test(s)) {
      for (const added of sql.matchAll(ADDED_LABEL)) {
        state.uncommittedLabels.add(added[1].replace(/''/g, "'"))
      }
    }
    if (isCommit(sql)) sawCommit = true
  }
  state.committed = committed
  return findings
}

/** Adds a finding to its migration for every NOT VALID constraint nothing validated. */
function unvalidatedConstraints(state: RunState): void {
  for (const constraint of state.constraints) {
    if (!constraint.validated && constraint.finding) constraint.findings.push(constraint.finding)
  }
}

function git(args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
}

/**
 * Raised when the base ref cannot be compared against `HEAD`.
 *
 * Distinct from "no migrations changed", which is the same empty list. Conflating
 * the two is how this check came to pass on a branch it had never read: an
 * unresolvable base made `git diff` fail, the failure became `[]`, and `[]`
 * printed as `✓ No new migrations to check`.
 */
class BaseRefUnusableError extends Error {
  constructor(readonly baseRef: string) {
    super(
      `Cannot diff against '${baseRef}'. The ref is missing, or was fetched without enough ` +
        `history for a merge-base. Fetch it with full history before running this check.`
    )
    this.name = 'BaseRefUnusableError'
  }
}

/** New migration files on this branch vs `mergeBase`, plus uncommitted ones locally. */
function changedMigrationFiles(baseRef: string, mergeBase: string): string[] {
  const files = new Set<string>()
  const inDir = (p: string) => p.startsWith(`${MIGRATIONS_DIR}/`) && p.endsWith('.sql')

  const committed = git([
    'diff',
    '--name-only',
    '--diff-filter=AM',
    mergeBase,
    'HEAD',
    '--',
    MIGRATIONS_DIR,
  ])
  /* Only a missing git binary is a legitimate skip, and `resolveFiles` detects that
     separately. A diff that fails with git present means the ref is unusable. */
  if (committed === null) throw new BaseRefUnusableError(baseRef)
  for (const f of committed.split('\n')) if (inDir(f)) files.add(f)

  const status = git(['status', '--porcelain', '--', MIGRATIONS_DIR])
  if (status) {
    for (const raw of status.split('\n')) {
      const p = raw.slice(3).trim()
      if (inDir(p)) files.add(p)
    }
  }
  // A migration deleted in the working tree (e.g. regenerated before commit) has
  // no SQL left to lint — skip it rather than crash on the read.
  return [...files].filter((f) => existsSync(path.join(ROOT, f)))
}

interface JournalEntry {
  idx: number
  when: number
  tag: string
}

/** A finding about the migration history rather than one statement. */
interface HistoryFinding {
  file: string
  rule: string
  message: string
}

function parseJournal(raw: string): JournalEntry[] {
  const entries = (JSON.parse(raw) as { entries?: unknown }).entries
  if (!Array.isArray(entries)) throw new Error(`${JOURNAL} has no entries array`)
  return entries as JournalEntry[]
}

/**
 * The journal's own invariants, plus, when the base journals migrations, that every one of them is
 * unchanged. drizzle applies entries in journal order and skips any whose `when` is not above the
 * newest applied `when`, so each entry's `when` must be above the one before it.
 */
function journalFindings(
  entries: JournalEntry[],
  baseEntries: JournalEntry[] | null,
  sqlFiles: string[]
): HistoryFinding[] {
  const findings: HistoryFinding[] = []
  const report = (rule: string, message: string) => findings.push({ file: JOURNAL, rule, message })

  const seen = new Set<string>()
  entries.forEach((entry, i) => {
    const previous = entries[i - 1]
    if (seen.has(entry.tag)) {
      report(
        'journal-duplicate-tag',
        `'${entry.tag}' is journaled twice, so its migration runs twice.`
      )
    }
    seen.add(entry.tag)
    if (!sqlFiles.includes(`${entry.tag}.sql`)) {
      report(
        'journal-missing-file',
        `Entry '${entry.tag}' has no ${entry.tag}.sql, so drizzle fails reading the journal on deploy.`
      )
    }
    const prefix = /^(\d{4})_[\w-]+$/.exec(entry.tag)?.[1]
    if (prefix === undefined || Number(prefix) !== entry.idx) {
      report(
        'journal-tag-mismatch',
        `Entry idx ${entry.idx} names '${entry.tag}'. A tag starts with its four-digit idx.`
      )
    }
    if (!previous) return
    if (!(entry.when > previous.when)) {
      report(
        'journal-when-order',
        `Entry '${entry.tag}' has when ${entry.when}, not above ${previous.when} of '${previous.tag}' before it. drizzle applies a migration only when its when is above the newest applied one, so a database that already ran '${previous.tag}' skips this one forever while a fresh one runs it. Set its when above ${previous.when} (a renumbered migration keeps its generation time, so raise it by hand).`
      )
    }
  })

  const tags = new Set(entries.map((entry) => entry.tag))
  for (const file of sqlFiles) {
    if (!tags.has(file.slice(0, -'.sql'.length)) && !UNJOURNALED_FILES.has(file)) {
      findings.push({
        file: `${MIGRATIONS_DIR}/${file}`,
        rule: 'journal-missing-entry',
        message: `No journal entry names ${file}, so it never runs. Generate migrations with drizzle-kit, which adds the entry.`,
      })
    }
  }

  baseEntries?.forEach((base, i) => {
    const entry = entries[i]
    if (entry?.tag === base.tag && entry.idx === base.idx && entry.when === base.when) return
    report(
      'journal-history-changed',
      `The base journals '${base.tag}' (idx ${base.idx}, when ${base.when}) as entry ${i}, and this change ${entry ? `has '${entry.tag}' (idx ${entry.idx}, when ${entry.when}) there` : 'removes it'}. Databases already ran it: keep its entry, and add new migrations after the last one.`
    )
  })
  return findings
}

/**
 * Migrations the base already journals, edited or deleted here. drizzle records each applied
 * migration by its `when` and never compares hashes, so an edit reaches only fresh databases and
 * they silently diverge from every existing one. Change the schema with a new migration.
 */
function editedAppliedMigrations(
  baseRef: string,
  mergeBase: string,
  baseEntries: JournalEntry[]
): HistoryFinding[] {
  const applied = new Set(baseEntries.map((entry) => `${MIGRATIONS_DIR}/${entry.tag}.sql`))
  const diff = git(['diff', '--name-status', '--no-renames', mergeBase, '--', MIGRATIONS_DIR])
  if (diff === null) throw new BaseRefUnusableError(baseRef)
  const findings: HistoryFinding[] = []
  for (const line of diff.split('\n')) {
    const [status, file] = line.split('\t')
    if (!file || !applied.has(file) || status === 'A') continue
    findings.push({
      file,
      rule: 'applied-migration-edited',
      message: `${status === 'D' ? 'Deleted' : 'Edited'} a migration the base already journals. Databases that applied it never see the change, and drizzle does not compare hashes, so fresh ones silently diverge from them. Revert it and make the change in a new migration.`,
    })
  }
  return findings
}

/**
 * The base's trailing entries that neither this branch nor `HEAD`'s parent has. Compared with the
 * base's tip because no merge-base is at hand (a CI job re-run after its base moved on has only the
 * tip, fetched shallow), those are migrations the base merged after this commit was made. The parent
 * is the base a pull request's merge commit was built on, or the previous merge-queue entry, so an
 * entry it has and this commit lacks was deleted here and stays checked.
 */
function entriesBehindBase(
  baseEntries: JournalEntry[],
  entries: JournalEntry[],
  sqlFiles: string[]
): JournalEntry[] {
  const parentRaw = git(['show', `HEAD^1:${JOURNAL}`])
  const tags = new Set(
    [...entries, ...(parentRaw === null ? [] : parseJournal(parentRaw))].map((entry) => entry.tag)
  )
  let start = baseEntries.length
  while (start > 0) {
    const { tag } = baseEntries[start - 1]
    if (tags.has(tag) || sqlFiles.includes(`${tag}.sql`)) break
    start--
  }
  return baseEntries.slice(start)
}

/**
 * The journal and applied-migration checks against `mergeBase`, or none when there is no journal.
 * With no merge-base (`null`) they compare with the tip of `baseRef`. When `baseMayHaveMoved`, that
 * tip can be ahead of this commit, so the migrations it merged after this commit are left out.
 * Elsewhere (a push, the merge queue) the base is behind this commit, and every entry stays checked.
 */
async function historyFindings(
  baseRef: string,
  mergeBase: string | null,
  baseMayHaveMoved: boolean
): Promise<HistoryFinding[]> {
  const journalPath = path.join(ROOT, JOURNAL)
  const base = mergeBase ?? baseRef
  const baseRaw = git(['show', `${base}:${JOURNAL}`])
  if (!existsSync(journalPath)) {
    return baseRaw === null
      ? []
      : [
          {
            file: JOURNAL,
            rule: 'journal-history-changed',
            message: 'Deleted the journal the base has, so drizzle cannot load any migration.',
          },
        ]
  }
  const entries = parseJournal(await readFile(journalPath, 'utf8'))
  const sqlFiles = (await readdir(path.join(ROOT, MIGRATIONS_DIR))).filter((f) =>
    f.endsWith('.sql')
  )
  let baseEntries = baseRaw === null ? null : parseJournal(baseRaw)
  if (baseEntries && mergeBase === null && baseMayHaveMoved) {
    const behind = entriesBehindBase(baseEntries, entries, sqlFiles)
    if (behind.length > 0) {
      console.warn(
        `⚠ No merge-base with '${baseRef}', so comparing with its tip. Skipping ${behind.length} migration(s) it journals after this branch: ${behind.map((entry) => entry.tag).join(', ')}.`
      )
      baseEntries = baseEntries.slice(0, baseEntries.length - behind.length)
    }
  }
  return [
    ...journalFindings(entries, baseEntries, sqlFiles),
    ...(baseEntries ? editedAppliedMigrations(baseRef, base, baseEntries) : []),
  ]
}

async function listSqlFiles(dir: string): Promise<string[]> {
  const out: string[] = []
  const entries = await readdir(dir, { withFileTypes: true })
  for (const e of entries) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...(await listSqlFiles(full)))
    else if (e.name.endsWith('.sql')) out.push(full)
  }
  return out
}

interface Resolved {
  files: string[]
  history: HistoryFinding[]
}

async function resolveFiles(argv: string[]): Promise<Resolved | null> {
  if (argv.includes('--all')) {
    const files = await listSqlFiles(path.join(ROOT, MIGRATIONS_DIR))
    return { files: files.map((f) => path.relative(ROOT, f)), history: [] }
  }
  const dirIdx = argv.indexOf('--dir')
  if (dirIdx !== -1) {
    const dir = argv[dirIdx + 1]
    if (!dir) throw new Error('--dir requires a path')
    const files = await listSqlFiles(path.resolve(dir))
    return { files: files.map((f) => path.relative(ROOT, f)), history: [] }
  }
  const baseRef = argv.find((a) => !a.startsWith('--')) ?? 'origin/staging'
  /* Checked before the diff: without git there is nothing to compare, and that is the
     one case where skipping is right. Every other failure must be loud. */
  if (git(['rev-parse', 'HEAD']) === null) {
    console.warn('⚠ git unavailable — skipping migration safety check.')
    return null
  }
  const mergeBase = git(['merge-base', baseRef, 'HEAD'])
  return {
    files: changedMigrationFiles(baseRef, mergeBase ?? baseRef),
    history: await historyFindings(baseRef, mergeBase, argv.includes('--base-may-have-moved')),
  }
}

async function main() {
  let resolved: Resolved | null
  try {
    resolved = await resolveFiles(process.argv.slice(2))
  } catch (error) {
    if (error instanceof BaseRefUnusableError) {
      console.error(`✗ Migration safety check could not run.\n  ${error.message}`)
      process.exit(1)
    }
    throw error
  }
  if (resolved === null) process.exit(0)
  const { files, history } = resolved

  let errors = 0
  let warnings = 0
  for (const finding of history) {
    errors++
    console.error(`\n  ✗ ${finding.file}  [${finding.rule}]`)
    console.error(`    → ${finding.message}`)
  }

  if (files.length === 0 && errors === 0) {
    console.log('✓ No new migrations to check.')
    process.exit(0)
  }

  /* migrate.ts applies pending migrations in filename order, and a COMMIT in one leaves every
     later one in autocommit. */
  const state = newRunState()
  const findingsByFile = new Map<string, Finding[]>()
  for (const rel of files.sort()) {
    findingsByFile.set(rel, lintSql(await readFile(path.join(ROOT, rel), 'utf8'), state))
  }
  unvalidatedConstraints(state)

  for (const [rel, findings] of findingsByFile) {
    if (findings.length === 0) continue
    console.error(`\n${rel}`)
    for (const f of findings.sort((a, b) => a.line - b.line)) {
      const icon = f.tier === 'error' ? '✗' : '⚠'
      if (f.tier === 'error') errors++
      else warnings++
      console.error(`  ${icon} ${rel}:${f.line}  [${f.rule}]`)
      console.error(`    ${f.statement.replace(/\s+/g, ' ').slice(0, 120)}`)
      console.error(`    → ${f.message}`)
    }
  }

  if (errors === 0) {
    console.log(
      warnings > 0
        ? `\n✓ No blocking migration issues (${warnings} warning(s) to review).`
        : '\n✓ Migrations are backward-compatible.'
    )
    process.exit(0)
  }
  console.error(
    `\nFound ${errors} blocking migration issue(s). Rewrite hard errors into expand/contract, or annotate contract ops once safe. See the /db-migrate skill.`
  )
  process.exit(1)
}

if (import.meta.main) main()
