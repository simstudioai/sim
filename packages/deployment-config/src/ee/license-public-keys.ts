/**
 * Public halves of the Ed25519 keys Sim signs license keys with, by key id
 * (base64url, raw 32 bytes). Rotation adds a key here before minting with it,
 * and removes the old one only after every key it signed has expired.
 */
export const LICENSE_PUBLIC_KEYS: Readonly<Record<string, string>> = {
  'sim-2026-11': 'tV85hs8oHlrmU_RR9_bgdOC4j8f1ryNlSZoMySwUz6Q',
}
