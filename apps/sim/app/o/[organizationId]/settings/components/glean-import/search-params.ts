import { createSerializer, parseAsStringLiteral } from 'nuqs/server'

const GLEAN_IMPORT_VIEWS = ['import', 'setup'] as const

export const gleanImportViewParam = {
  key: 'view',
  parser: parseAsStringLiteral(GLEAN_IMPORT_VIEWS)
    .withDefault('import')
    .withOptions({ history: 'push', clearOnDefault: true }),
} as const

export const serializeGleanImportView = createSerializer({
  [gleanImportViewParam.key]: gleanImportViewParam.parser,
})
