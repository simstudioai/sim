import { readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Reads a large generated JSON file from `.content/` on first use. Never `import` one: the bundler
 * turns it into `JSON.parse` of one giant string literal, and for the 48–55 MB catalog and search
 * index that peaks above 5 GB and stalls a serverless cold start for 10–20 seconds.
 * `outputFileTracingIncludes` in `next.config.ts` ships these files with the routes that read them.
 */
export function readGeneratedContent<T>(file: 'catalog.json' | 'search.json'): T {
  return JSON.parse(readFileSync(path.join(process.cwd(), '.content', file), 'utf8')) as T
}
