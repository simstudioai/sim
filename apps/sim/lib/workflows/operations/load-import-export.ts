/**
 * Loads workflow import/export on demand. Parsing, sanitizing and migrating workflows
 * reaches the block registry, and the workspace sidebar mounts the hooks that offer
 * import and export on every page, so they load the module when one actually runs.
 */
export const loadImportExport = () => import('@/lib/workflows/operations/import-export')
