import {
  readEncryptionKey,
  readEncryptionKeyOrNull,
  readOpeningKey,
  unopenedValueDetails,
  UNUSABLE_KEY_REASON,
} from '@sim/db/sealed-text'
import { createLogger } from '@sim/logger'
import { isSealed, seal, sealedKeyId, sealingKeyId, unseal } from '@sim/security/encryption'
import { isFalsyEnv } from '@sim/utils/coerce'
import { customType } from 'drizzle-orm/pg-core'
import { sealSecretLeaves, sealSubBlocks, type SecretLeafShape } from './secret-leaves'

const logger = createLogger('SealedJson')
/** Operators read the sealing state and key id from this report, so it logs at any level. */
const reportLogger = createLogger('WorkflowSecretSealing', { enabled: true, logLevel: 'INFO' })

let reportedUnopenedLeaf = false
let reportedSealing = false

/**
 * The one context every sealed leaf of a JSON column is bound to. A secret typed into a block is
 * copied verbatim between the workflow's draft, its deployment versions, its execution snapshots
 * and the webhook config its trigger deploys, so all of them share one context and a sealed leaf
 * stays openable wherever it is copied. It differs from every `sealedText` context
 * (`<table>.<column>`), so a leaf can never be opened as an account token or the reverse.
 */
export const SEALED_JSON_CONTEXT = 'workflow-field-secret:v1'

/**
 * The leaf an envelope holds, or the envelope itself when it does not open. Leaves are copied from
 * text people type into fields, so a string shaped like an envelope may be one nobody sealed; it
 * reads back as typed (never as another context's plaintext) instead of failing the whole read,
 * which for a query over many rows would fail every other row with it. A deployment without a
 * usable key still throws. Webhook auth refuses a config field still holding an envelope, so an
 * unopened secret is never mistaken for an absent one.
 */
function openLeaf(envelope: string): unknown {
  const key = readOpeningKey()
  try {
    return JSON.parse(unseal(envelope, key, SEALED_JSON_CONTEXT))
  } catch (error) {
    reportUnopenedLeaf(error, envelope)
    return envelope
  }
}

function reportUnopenedLeaf(error: unknown, envelope: string): void {
  if (reportedUnopenedLeaf) return
  reportedUnopenedLeaf = true
  logger.warn(
    'A sealed JSON leaf did not open and was read as stored',
    unopenedValueDetails(error, envelope)
  )
}

/**
 * Opens every sealed leaf in `value`, at any depth. A sealed leaf is the envelope of the leaf's
 * JSON text (`seal(JSON.stringify(leaf), key, SEALED_JSON_CONTEXT)`), so a secret that was not a
 * string comes back as the type it was. Everything else is returned as stored, and a value without
 * a sealed leaf is returned as the same object.
 */
function openSealedJson(value: unknown): unknown {
  if (typeof value === 'string') return isSealed(value) ? openLeaf(value) : value
  if (Array.isArray(value)) {
    let opened: unknown[] | undefined
    value.forEach((item, index) => {
      const next = openSealedJson(item)
      if (next !== item) {
        opened ??= [...value]
        opened[index] = next
      }
    })
    return opened ?? value
  }
  if (value && typeof value === 'object') {
    let opened: Record<string, unknown> | undefined
    for (const [field, item] of Object.entries(value)) {
      const next = openSealedJson(item)
      if (next !== item) {
        opened ??= { ...value }
        opened[field] = next
      }
    }
    return opened ?? value
  }
  return value
}

/**
 * Opens every sealed leaf in a value read outside its column, such as a JSON path a query selects
 * (`state -> 'blocks'`); pass it to `.mapWith()` so the raw read decodes like the column does. `T`
 * is the type the query already declares for the value (`sql<T>`), as unchecked as that was.
 */
export function openSealedJsonValue<T = unknown>(value: unknown): T {
  return openStoredJson(value) as T
}

function openStoredJson(value: unknown): unknown {
  if (typeof value !== 'string') return openSealedJson(value)
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return value
  }
  return openSealedJson(parsed)
}

/**
 * A sealed leaf as it appears inside compact JSON text: the envelope as a whole JSON string value,
 * right after `:`, `,` or `[` and right before `,`, `}` or `]`. Text inside another string has its
 * quotes escaped (`\\"`), so it never sits between those delimiters.
 */
const QUOTED_ENVELOPE =
  /(?<=[:,[])"(enc:v1:[0-9a-f]{8}:[0-9a-f]{24}:(?:[0-9a-f]{2})*:[0-9a-f]{32})"(?=[,}\]])/g

/**
 * A paused run's seed keeps its snapshot as a JSON string, so its sealed leaves sit inside that
 * string. Each quoted envelope is swapped in place for the JSON text it seals, which is exactly the
 * text it replaced, so the snapshot is neither parsed nor re-serialized here; one that does not
 * open stays as stored, like any other leaf.
 */
function openPausedSnapshot(seed: unknown): unknown {
  if (!seed || typeof seed !== 'object' || Array.isArray(seed)) return seed
  const snapshot = (seed as Record<string, unknown>).snapshot
  if (typeof snapshot !== 'string' || !snapshot.includes('"enc:v1:')) return seed
  let key: Buffer | undefined
  const opened = snapshot.replace(QUOTED_ENVELOPE, (quoted, envelope: string) => {
    key ??= readOpeningKey()
    try {
      const text = unseal(envelope, key, SEALED_JSON_CONTEXT)
      JSON.parse(text)
      return text
    } catch (error) {
      reportUnopenedLeaf(error, envelope)
      return quoted
    }
  })
  return opened === snapshot ? seed : { ...seed, snapshot: opened }
}

const OPTED_OUT_REASON = 'ENCRYPT_WORKFLOW_SECRETS turns it off'

/**
 * Why this process writes workflow secrets unsealed, or null when it seals them. Sealing is on
 * whenever `ENCRYPTION_KEY` is a usable 64-character hex key, unless `ENCRYPT_WORKFLOW_SECRETS`
 * opts out with `false`, `0`, `no` or `off`. Reads open sealed values regardless.
 */
export function workflowSecretSealingDisabledReason(): string | null {
  if (isFalsyEnv(process.env.ENCRYPT_WORKFLOW_SECRETS)) return OPTED_OUT_REASON
  return readEncryptionKeyOrNull() ? null : UNUSABLE_KEY_REASON
}

/** The key writes are sealed with, or null to write as given. */
function writeSealingKey(): Buffer | null {
  return workflowSecretSealingDisabledReason() ? null : readEncryptionKey()
}

/**
 * Logs once per process whether writes seal workflow secrets, why not, and the key id (never the
 * key). An unusable key is a warning whatever the flag says: sealed values will not open.
 */
export function reportWorkflowSecretSealing(): void {
  if (reportedSealing) return
  reportedSealing = true
  const reason = workflowSecretSealingDisabledReason()
  const key = readEncryptionKeyOrNull()
  const message = `Workflow secret sealing: ${reason ? `disabled (${reason})` : 'enabled'}`
  if (!key) {
    reportLogger.warn(`${message}; ${UNUSABLE_KEY_REASON}, so sealed values will not open`, {
      keyId: null,
    })
    return
  }
  reportLogger.info(message, { keyId: key ? sealingKeyId(key) : null })
}

/**
 * Seals a leaf, leaving one that is already an envelope this column opens under `key`. A string
 * that only has an envelope's shape (typed by someone, or sealed for another context) is sealed
 * like any other value, so the shape alone never lets a secret through unsealed. With
 * `keepForeignKeys`, an envelope sealed under another key is left as it is (a backfill must not
 * wrap what another deployment key sealed); the column's own writes seal it like any other value.
 */
function leafSealer(key: Buffer, { keepForeignKeys = false }: { keepForeignKeys?: boolean } = {}) {
  const ownKeyId = sealingKeyId(key)
  return (value: unknown) => {
    if (typeof value === 'string' && isSealed(value)) {
      if (keepForeignKeys && sealedKeyId(value) !== ownKeyId) return value
      try {
        unseal(value, key, SEALED_JSON_CONTEXT)
        return value
      } catch {}
    }
    return seal(JSON.stringify(value), key, SEALED_JSON_CONTEXT)
  }
}

/**
 * `value` with the literal secrets at `shape`'s secret positions sealed, or `value` itself while
 * sealing is off. Only values a person typed are sealed; reference-only text never is.
 */
export function sealWorkflowSecrets(value: unknown, shape: SecretLeafShape): unknown {
  const key = writeSealingKey()
  return key ? sealSecretLeaves(value, shape, leafSealer(key)) : value
}

/**
 * A block's draft fields with every secret sealed, for a writer that knows the block's type. The
 * `sub_blocks` column cannot see the type, so on its own it seals only the ids that are a secret in
 * every block; a writer that passes its rows through this also seals the type's own secret ids.
 */
export function sealBlockSubBlocks<T>(blockType: string, subBlocks: T): T {
  const key = writeSealingKey()
  return key ? (sealSubBlocks(subBlocks, blockType, leafSealer(key)) as T) : subBlocks
}

interface SealedJsonOptions {
  dataType: 'json' | 'jsonb'
  /**
   * Where the column keeps typed secrets; see {@link SecretLeafShape}. Without one, writes are
   * stored as given while reads still open sealed leaves. A column starts that way for one release,
   * so every process that reads it can open envelopes before any writer stores one.
   */
  shape?: SecretLeafShape
}

/**
 * A `json` or `jsonb` column whose secret leaves are sealed at rest (see
 * {@link SEALED_JSON_CONTEXT}). Reads parse the stored JSON exactly as Drizzle's `json()`/`jsonb()`
 * do, then open every sealed leaf, so readers see plaintext and legacy rows read unchanged. Writes
 * seal the literal secrets at the shape's positions while {@link workflowSecretSealingDisabledReason}
 * is null, and store the value as given otherwise. SQL that reads a path (`->>`) sees a sealed leaf
 * as stored, so only a leaf no SQL reads may be sealed (`generate:secret-fields` enforces this).
 */
export function sealedJson(name: string, { dataType, shape }: SealedJsonOptions) {
  return customType<{ data: unknown; driverData: unknown }>({
    dataType() {
      return dataType
    },
    toDriver(value) {
      return JSON.stringify(shape ? sealWorkflowSecrets(value, shape) : value)
    },
    fromDriver(value) {
      const opened = openStoredJson(value)
      return shape === 'pausedSnapshot' ? openPausedSnapshot(opened) : opened
    },
  })(name)
}

/**
 * `value` (a column's stored JSON) with its literal secrets sealed under `key`, for a backfill that
 * writes past the column codec. `blockType` names a `workflow_blocks` row's block, as
 * {@link sealBlockSubBlocks} does. A value already sealed under another key is left as it is.
 * Returns `value` itself when nothing needs sealing.
 */
export function sealStoredJson(
  value: unknown,
  shape: SecretLeafShape,
  key: Buffer,
  blockType?: string
): unknown {
  const sealLeaf = leafSealer(key, { keepForeignKeys: true })
  return shape === 'subBlocks' && blockType !== undefined
    ? sealSubBlocks(value, blockType, sealLeaf)
    : sealSecretLeaves(value, shape, sealLeaf)
}

/**
 * `value` (a column's stored JSON) with every sealed leaf opened, as the column reads it, for a
 * backfill's rollback (`unseal`).
 */
export function openStoredJsonForShape(value: unknown, shape: SecretLeafShape): unknown {
  const opened = openStoredJson(value)
  return shape === 'pausedSnapshot' ? openPausedSnapshot(opened) : opened
}
