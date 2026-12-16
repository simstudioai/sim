import { parseAsStringLiteral } from 'nuqs/server'

/** A file's open tab, Details or Access, so Back and a shared link keep it. */
export const fileViewParams = {
  fileTab: parseAsStringLiteral(['details', 'access'] as const).withDefault('details'),
}

/** Switching tabs replaces the entry, and the default tab clears from the URL. */
export const fileViewUrlKeys = {
  history: 'replace',
  clearOnDefault: true,
  urlKeys: { fileTab: 'tab' },
} as const
