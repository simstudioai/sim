import { sha256Hex } from '@sim/security/hash'

/** A version for a place whose provider gives it none: it changes when what it is made of does. */
export function versionOf(...parts: Array<string | null>): string {
  return sha256Hex(JSON.stringify(parts)).slice(0, 32)
}
