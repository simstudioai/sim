import { getFiletypeFromFileName, type SupportedLanguages } from '@pierre/diffs'
import { normalizeMimeType } from '@/lib/uploads/utils/mime'
import { SIM_PAGE_CONTENT_TYPE } from '@/lib/workspace-files/page-content-type'

/**
 * Syntax for a file whose name does not give it away, by MIME type. A name with a known
 * extension wins; the editor infers that itself.
 */
const LANGUAGE_BY_MIME: Partial<Record<string, SupportedLanguages>> = {
  'text/javascript': 'javascript',
  'application/javascript': 'javascript',
  'text/typescript': 'typescript',
  'application/typescript': 'typescript',
  'text/x-python': 'python',
  'application/json': 'json',
  'text/x-shellscript': 'bash',
  'text/x-sh': 'bash',
  'text/css': 'css',
  'text/html': 'html',
  [SIM_PAGE_CONTENT_TYPE]: 'markdown',
  'text/xml': 'xml',
  'application/xml': 'xml',
  'image/svg+xml': 'xml',
  'text/x-sql': 'sql',
  'application/x-yaml': 'yaml',
  'text/markdown': 'markdown',
  'text/x-mermaid': 'markdown',
}

/** The syntax to pass the editor for `file`, or undefined to let its name decide. */
export function languageOverride(file: {
  type: string
  name: string
}): SupportedLanguages | undefined {
  return getFiletypeFromFileName(file.name) === 'text'
    ? LANGUAGE_BY_MIME[normalizeMimeType(file.type)]
    : undefined
}
