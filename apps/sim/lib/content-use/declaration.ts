/**
 * Whether a tool or agent command records a use of the knowledge base documents or workspace
 * files whose content it returns (`recordContentUse`). `records`: it returns their content (a
 * search hit, a chunk, a read, a download) through a path that stamps it. `none`: it returns only
 * listings, metadata or names, or it writes. Every knowledge and file tool declares one
 * (`check:content-use`), as does every Chat server tool and agent command.
 */
export type ContentUseDeclaration = 'records' | 'none'
