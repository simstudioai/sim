import { readFileSync, statSync } from 'node:fs'

/**
 * Returns a reader for a large generated JSON file in `.content/`. Never `import` one: the bundler
 * turns it into `JSON.parse` of one giant string literal, which for the 48–55 MB catalog and search
 * index peaks around 4–5 GB and stalls a serverless cold start for 10–20 seconds.
 *
 * Production parses the file once. Development re-reads it whenever `compile-content --watch`
 * rewrites it, since the bundler no longer tracks it. Callers pass a literal
 * `path.join(process.cwd(), '.content', '<file>')` so file tracing ships only that file.
 */
export function generatedJsonReader<T>(filePath: string, prepare: (data: unknown) => T): () => T {
  let cached: { value: T; modified: number } | undefined
  return () => {
    const modified = process.env.NODE_ENV === 'development' ? statSync(filePath).mtimeMs : 0
    if (cached?.modified !== modified)
      cached = { value: prepare(JSON.parse(readFileSync(filePath, 'utf8'))), modified }
    return cached.value
  }
}
