import { createSerializer, parseAsStringLiteral } from 'nuqs/server'

/** `choose` is the list of what comes over, for someone who has imported before. */
const GLEAN_IMPORT_VIEWS = ['import', 'choose', 'setup'] as const

export const gleanImportViewParam = {
  key: 'view',
  parser: parseAsStringLiteral(GLEAN_IMPORT_VIEWS)
    .withDefault('import')
    .withOptions({ history: 'push', clearOnDefault: true }),
} as const

export const serializeGleanImportView = createSerializer({
  [gleanImportViewParam.key]: gleanImportViewParam.parser,
})
