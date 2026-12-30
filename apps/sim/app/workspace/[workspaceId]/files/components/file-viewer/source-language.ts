import { getFiletypeFromFileName, type SupportedLanguages } from '@pierre/diffs'
import { normalizeMimeType } from '@/lib/uploads/utils/mime'
import { SIM_PAGE_CONTENT_TYPE } from '@/lib/workspace-files/page-content-type'

/**
 * Syntax for a file whose name does not give it away, by MIME type. A name with a known
 * extension wins.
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

/**
 * The syntax the editor shows `file` in: its name's, or its MIME type's when the name does not
 * give it away. The editor reads its language once, so a caller keys it by this value to open a
 * new editor when a rename changes the kind of file.
 */
export function sourceLanguage(file: { type: string; name: string }): SupportedLanguages {
  const named = getFiletypeFromFileName(file.name)
  return named === 'text' ? (LANGUAGE_BY_MIME[normalizeMimeType(file.type)] ?? named) : named
}
