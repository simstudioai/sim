#!/usr/bin/env bun
/**
 * Asserts three properties of tracked source text that no linter covers.
 *
 * No raw `U+0000`. Git classifies a file as binary the moment its contents hold
 * a NUL byte, so a single stray `U+0000` written as a literal turns the whole
 * file into `Bin 0 -> 4102 bytes` in every diff — a reviewer sees not one line
 * of it, and `git grep`, formatters, and editors treat it as opaque or silently
 * normalize the byte away. `apps/sim/lib/api/server/nul-byte-boundary.test.ts`
 * shipped exactly that way, and two older files had done the same unnoticed.
 * The escape `'\u0000'` produces an identical string at runtime, so this costs
 * nothing to satisfy. `.gitattributes` forces source files to diff as text as a
 * second layer, which makes a violation visible; this audit is what keeps one
 * from landing in the first place.
 *
 * No `next/script` carrying a non-JavaScript `type` (JSON-LD, `application/json`,
 * a template) in `apps/**`. `next/script` loads and executes JavaScript: its
 * default `afterInteractive` strategy renders nothing on the server and injects
 * the tag from an effect, and `beforeInteractive` pushes it onto the
 * `self.__next_s` client queue, so the data never appears in the served HTML
 * that crawlers read. The docs JSON-LD shipped that way twice. Data belongs in a
 * native `<script type='application/ld+json'>` whose payload escapes `<`
 * (`serializeJsonLd`), as Next's JSON-LD guide prescribes.
 *
 * No retired styling forms in `apps/sim`, `packages/emcn` or `packages/workflow-renderer`
 * (`.claude/rules/sim-styling.md`):
 * an arbitrary font weight (`font-[450]`), a stock weight off the three steps (`font-thin`,
 * `font-extralight`, `font-light`, `font-bold`, `font-extrabold`, `font-black`) or a
 * `--font-weight-*` variable, since weight is three stock steps and values between them do not
 * read as hierarchy; the hand-written `leading-[18px]`
 * and `tracking-[-0.02em]` that `text-control` and `tracking-title` name; and a line hand-rolled as
 * `shadow-[inset_0_-1px_0_…]`, which has its own width and renders at double weight beside every
 * `border-*` that follows `--border-width` (in a styled TS module, `check:source-conventions`
 * `arbitrary-radius-shadow` owns that one, so a line fails one audit, not two). React-email templates render without the app's theme,
 * so a file that imports `@react-email/` may use an off-scale weight, leading or tracking.
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describeFile } from './source-conventions/core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Extensions whose contents are source text a human reads in review. */
const SOURCE_EXTENSIONS = [
  '*.ts',
  '*.tsx',
  '*.js',
  '*.jsx',
  '*.mjs',
  '*.cjs',
  '*.json',
  '*.md',
  '*.mdx',
  '*.css',
  '*.yml',
  '*.yaml',
  '*.toml',
  '*.sql',
  '*.sh',
]

/** `type` values `next/script` exists to load; `text/partytown` is its `worker` strategy. */
const EXECUTABLE_SCRIPT_TYPES = new Set([
  '',
  'module',
  'text/javascript',
  'application/javascript',
  'text/partytown',
])

/** `import Script from 'next/script'` (optionally with named imports) or `import { default as Script }`. */
const NEXT_SCRIPT_IMPORT =
  /import\s+(?:(\w+)\s*(?:,\s*\{[^}]*\}\s*)?|\{[^}]*\bdefault\s+as\s+(\w+)[^}]*\}\s*)from\s*['"]next\/script['"]/

/**
 * MDX fenced and inline code, which a docs page displays rather than renders. An inline span
 * directly inside a JSX expression (`{`…`}`, `=`…, `(`…) is a template literal, not code, so it
 * is left intact for the `type` check.
 */
const MDX_CODE = /```[\s\S]*?```|(?<![{=($\w])`[^`\n]*`/g
/** The start of the element's own `type` prop — not a suffix like `data-type`. */
const TYPE_PROP = /(?:^|\s)type\s*=\s*/
/** A statically known `type` value right after {@link TYPE_PROP}. */
const LITERAL_TYPE_VALUE = /^(?:'([^']*)'|"([^"]*)"|\{\s*(?:'([^']*)'|"([^"]*)"|`([^`$]*)`)\s*\})/

/** The attribute text of the JSX opening tag that starts at `start`, skipping `>` inside braces. */
function openingTagAttributes(source: string, start: number): string {
  let depth = 0
  for (let index = start; index < source.length; index++) {
    const char = source[index]
    if (char === '{') depth++
    else if (char === '}') depth--
    else if (char === '>' && depth === 0) return source.slice(start, index)
  }
  return source.slice(start)
}

/**
 * Line numbers of `next/script` elements in `source` whose `type` is not JavaScript. A `type` set
 * from an expression fails closed: the audit cannot prove it executable.
 */
function findDataNextScripts(source: string): number[] {
  const importMatch = NEXT_SCRIPT_IMPORT.exec(source)
  const localName = importMatch?.[1] ?? importMatch?.[2]
  if (!localName) return []
  const lines: number[] = []
  for (const match of source.matchAll(new RegExp(`<${localName}\\b`, 'g'))) {
    const attributes = openingTagAttributes(source, match.index + match[0].length)
    const typeProp = TYPE_PROP.exec(attributes)
    if (!typeProp) continue
    const literal = LITERAL_TYPE_VALUE.exec(attributes.slice(typeProp.index + typeProp[0].length))
    const type = literal?.slice(1).find((value) => value !== undefined)
    if (type !== undefined && EXECUTABLE_SCRIPT_TYPES.has(type.trim().toLowerCase())) continue
    lines.push(source.slice(0, match.index).split('\n').length)
  }
  return lines
}

/**
 * Forms `sim-styling.md` retires, each with the fix its message gives. `needle` is a literal every
 * match contains, so a file without it skips the regex.
 */
/**
 * `emailExempt`: React Email templates can't use the app's theme classes, so arbitrary values stay.
 * `styledModuleOwned`: `check:source-conventions` reports it in a styled TS module, so this audit
 * covers only the rest (emcn, the workflow renderer, CSS and MDX).
 */
const RETIRED_STYLES: Array<{
  needle: string
  pattern: RegExp
  fix: string
  emailExempt?: true
  styledModuleOwned?: true
}> = [
  {
    needle: 'font-[',
    pattern: /(?<![\w-])font-\[\d+(?:\.\d+)?\]/g,
    fix: 'use font-normal, font-medium or font-semibold (or no class: 400 is inherited)',
    emailExempt: true,
  },
  {
    needle: 'font-',
    pattern: /(?<![\w-])font-(?:thin|extralight|light|bold|extrabold|black)(?![\w-])/g,
    fix: 'use font-normal, font-medium or font-semibold (or no class: 400 is inherited)',
    emailExempt: true,
  },
  {
    needle: '--font-weight-',
    pattern: /--font-weight-[\w-]+/g,
    fix: 'use font-normal, font-medium or font-semibold; weight has no variables',
  },
  {
    needle: 'leading-[18px]',
    pattern: /(?<![\w-])leading-\[18px\]/g,
    fix: 'use leading-4.5, or text-control when the text is 13px (it carries the 18px leading)',
    emailExempt: true,
  },
  {
    needle: 'tracking-[-0.02em]',
    pattern: /(?<![\w-])tracking-\[-0\.02em\]/g,
    fix: 'use tracking-title',
    emailExempt: true,
  },
  {
    needle: 'shadow-[inset_0_-1px_0',
    pattern: /shadow-\[inset_0_-1px_0/g,
    fix: 'draw the line with a border-* utility so it follows --border-width',
    styledModuleOwned: true,
  },
]
const STYLED_SOURCE =
  /^(?:apps\/sim|packages\/emcn|packages\/workflow-renderer)\/.*\.(?:[jt]sx?|css|mdx)$/

/** `file:line form → fix` for every retired styling form in one `apps/sim` or emcn source. */
export function findRetiredStyles(file: string, text: string): string[] {
  const present = RETIRED_STYLES.filter(({ needle }) => text.includes(needle))
  if (present.length === 0) return []
  const emailTemplate = text.includes('@react-email/')
  const styledModule = /\.tsx?$/.test(file) && describeFile(file, text).styled
  const offenders: string[] = []
  for (const { pattern, fix, emailExempt, styledModuleOwned } of present) {
    if (emailExempt && emailTemplate) continue
    if (styledModuleOwned && styledModule) continue
    for (const match of text.matchAll(pattern)) {
      const line = text.slice(0, match.index).split('\n').length
      offenders.push(`${file}:${line} ${match[0]} → ${fix}`)
    }
  }
  return offenders
}

async function main(): Promise<void> {
  const listed = spawnSync('git', ['ls-files', '-z', '--', ...SOURCE_EXTENSIONS], {
    cwd: ROOT,
    encoding: 'buffer',
    maxBuffer: 256 * 1024 * 1024,
  })

  if (listed.status !== 0) {
    console.error(`Source-text audit failed: \`git ls-files\` exited ${listed.status}.`)
    process.exit(1)
  }

  const files = listed.stdout
    .toString('utf8')
    .split('\0')
    .filter((entry) => entry.length > 0)

  const nulOffenders: string[] = []
  const dataScriptOffenders: string[] = []
  const styleOffenders: string[] = []
  const decoder = new TextDecoder()
  for (const file of files) {
    const source = Bun.file(path.join(ROOT, file))
    if (!(await source.exists())) continue
    const bytes = await source.bytes()
    if (bytes.includes(0)) nulOffenders.push(file)
    let decodedText: string | undefined
    const decode = () => (decodedText ??= decoder.decode(bytes))
    if (STYLED_SOURCE.test(file)) styleOffenders.push(...findRetiredStyles(file, decode()))
    if (file.startsWith('apps/') && /\.(?:[jt]sx|mdx)$/.test(file)) {
      const decoded = decode()
      const text = file.endsWith('.mdx')
        ? decoded.replace(MDX_CODE, (code) => code.replace(/[^\n]/g, ' '))
        : decoded
      if (!text.includes('next/script')) continue
      for (const line of findDataNextScripts(text)) dataScriptOffenders.push(`${file}:${line}`)
    }
  }

  if (nulOffenders.length > 0) {
    console.error(
      `Source-text audit failed: ${nulOffenders.length} tracked source file(s) contain a raw NUL byte,\n` +
        `which makes git treat them as binary and hides their contents from review.\n\n${nulOffenders
          .map((file) => `  ${file}`)
          .join(
            '\n'
          )}\n\n  Write the character as the escape '\\u0000' instead — the runtime string is identical.\n`
    )
  }

  if (dataScriptOffenders.length > 0) {
    console.error(
      `Source-text audit failed: ${dataScriptOffenders.length} \`next/script\` element(s) carry a non-JavaScript \`type\`,\n` +
        `which next/script never writes into the server HTML, so crawlers never see the data.\n\n${dataScriptOffenders
          .map((location) => `  ${location}`)
          .join(
            '\n'
          )}\n\n  Render a native <script type='application/ld+json' dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }} />\n` +
        `  instead, as apps/docs/components/structured-data.tsx does.\n`
    )
  }

  if (styleOffenders.length > 0) {
    console.error(
      `Source-text audit failed: ${styleOffenders.length} retired styling form(s) in apps/sim or emcn\n` +
        `(.claude/rules/sim-styling.md "Font Weight", "Color Tokens", "Line weight").\n\n${styleOffenders
          .map((offender) => `  ${offender}`)
          .join('\n')}\n`
    )
  }

  if (nulOffenders.length > 0 || dataScriptOffenders.length > 0 || styleOffenders.length > 0) {
    process.exit(1)
  }

  console.log(
    `Source-text audit passed (${files.length} files, no raw NUL bytes, no data-typed next/script, no retired styling forms).`
  )
}

if (import.meta.main) await main()
