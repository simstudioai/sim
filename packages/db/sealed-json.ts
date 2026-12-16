import { readEncryptionKey } from '@sim/db/sealed-text'
import { createLogger } from '@sim/logger'
import { isSealed, unseal } from '@sim/security/encryption'
import { customType } from 'drizzle-orm/pg-core'

const logger = createLogger('SealedJson')

let reportedUnopenedLeaf = false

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
  const key = readEncryptionKey()
  try {
    return JSON.parse(unseal(envelope, key, SEALED_JSON_CONTEXT))
  } catch {
    if (!reportedUnopenedLeaf) {
      reportedUnopenedLeaf = true
      logger.warn('A sealed JSON leaf did not open and was read as stored')
    }
    return envelope
  }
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

interface SealedJsonOptions {
  dataType: 'json' | 'jsonb'
}

/**
 * A `json` or `jsonb` column whose leaves may be sealed at rest (see {@link SEALED_JSON_CONTEXT}).
 * Reads parse the stored JSON exactly as Drizzle's `json()`/`jsonb()` do, then open every sealed
 * leaf, so readers see plaintext and legacy rows read unchanged. Writes store the value as given;
 * sealing writes is a later change. SQL that reads a path (`->>`) sees a sealed leaf as stored, so
 * only a leaf no SQL reads may be sealed.
 */
export function sealedJson(name: string, { dataType }: SealedJsonOptions) {
  return customType<{ data: unknown; driverData: unknown }>({
    dataType() {
      return dataType
    },
    toDriver(value) {
      return JSON.stringify(value)
    },
    fromDriver(value) {
      if (typeof value !== 'string') return openSealedJson(value)
      let parsed: unknown
      try {
        parsed = JSON.parse(value)
      } catch {
        return value
      }
      return openSealedJson(parsed)
    },
  })(name)
}
