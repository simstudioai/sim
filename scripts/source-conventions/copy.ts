/**
 * Product copy and formatting (`.claude/rules/sim-ui-copy.md`): error toasts, the wording UI copy
 * avoids, the ellipsis character, and dates, times and counts through the shared formatters.
 * "UI module" is `UI_MODULE` in `core.ts`: `apps/sim` `app/` outside `app/api/`, `components/`,
 * and `ee/` outside a feature's server folders. Tests are not read.
 *
 * - `ui-copy` (`sim-ui-copy.md`): an error toast's title (`toastError`, `toast.error`; each branch
 *   of a conditional, a template's head) that does not open `Couldn't `, anywhere in `apps/sim`;
 *   and in UI modules, a copy prop (`title`, `label`, `description`, `fallback`, `disabledReason`,
 *   `placeholder`, `aria-label`, as a JSX attribute or object key) or JSX text that opens
 *   `Failed to` / `Could not` / `Unable to`, a placeholder that opens `Enter `, `Select a `,
 *   `Select an `, `Select the ` or `Choose ` (a picker reads `Select {noun}`), or opens `Search` without being
 *   `Search {noun}…`, a `title` that ends in `?`, and `Copied!`. Also in UI modules: a toast title
 *   (`toast…(`, `toastError(`) that ends in `.`; JSX text that opens `Select a/an/the ` (a
 *   nothing-picked line reads `No {noun} selected`) or reads `No … found` (`No matching {noun}`);
 *   and `will be` in a `ChipConfirmModal`'s `text` (a confirm body is present tense). Product copy
 *   (UI modules outside the email templates) also never ends in `!`, says `successfully`, opens
 *   `Are you sure`, reads `Go back` or `Create new …`/`Add new …` (a create command is `New …`), labels a command `See …` (a copy prop, or the text of a chip, button, link or menu row; it is `View …`), or titles a
 *   confirm `Delete selected` (it names the item or the count), in a copy prop, JSX text or a
 *   toast title.
 * - `toast-error-helper` (`sim-ui-copy.md` "Toast"): `toast.error(…)` whose `description` is
 *   `getUserFacingErrorMessage(error, '')` (what `toastError` does) or a caught error's raw
 *   `error.message` (transport text `toastError` filters out). `lib/api/client/error-toast.ts` is
 *   the helper and is exempt. Covers all of `apps/sim`, hooks included.
 * - `toast-title-only` (`sim-ui-copy.md` "Toast"): `toast.info(…)` or `toast.success(…)` whose
 *   options carry a `description`, or a plain `toast({…})` with a `description` whose `variant` is
 *   not the literal `'error'` or `'warning'`. Only an error or warning toast has a second line,
 *   for the failure detail or what to do next; a partial failure is a `toast.warning`. Every
 *   non-test file.
 * - `ascii-ellipsis` (`.claude/rules/sim-ui-copy.md`): a string, template or JSX text literal in an
 *   `apps/sim` UI module (`app/` outside `app/api/`, `components/`, `ee/` outside a feature's server
 *   folders) writes three dots where the copy means `…`: dots that trail a word (`Loading...`) or
 *   open an interpolation. Dots that run into a name or a bracket (`...rest`, `[...a]`)
 *   are spread or rest syntax, and dots inside a sample's quotes, brackets, path or token (`"..."`,
 *   `{ ... }`, `https://...`) are placeholders; neither is counted.
 * - `locale-format` (`sim-ui-copy.md` "Wording"): `.toLocaleString(`, `.toLocaleDateString(`,
 *   `.toLocaleTimeString(`, `new Intl.DateTimeFormat(` or a `date-fns` import in a UI module. Dates,
 *   times and counts go through the shared formatters (`formatDate`, `formatDay`,
 *   `formatRelativeTime`, `formatCount` in `@sim/utils/formatting`; `lib/core/utils/date-display`)
 *   so every surface reads the same.
 *   In emcn and the extension and desktop shells, which may pass an explicit locale, only a
 *   `toLocale*String()` with no arguments counts: it formats in the host's locale, so the server
 *   render and the browser can disagree.
 */
import {
  type Check,
  isCallExpression,
  isMemberExpression,
  jsxAttributeName,
  jsxAttributeText,
  jsxElementName,
  lineOf,
  type Node,
  ownText,
  propertyKeyName,
  type RuleSet,
  stringChunks,
  stringValue,
  titleStarts,
  unwrap,
  type Violation as SourceViolation,
  walk,
} from './core'

const FIXES = {
  'ui-copy':
    'Reword the copy the detail line quotes as .claude/rules/sim-ui-copy.md says ("By kind of copy" and "Wording").',
  'toast-error-helper':
    'Call `toastError(title, error)` from `@/lib/api/client/error-toast`; it already puts `getUserFacingErrorMessage(error, \'\')` in the description (.claude/rules/sim-ui-copy.md "Toast").',
  'toast-title-only':
    'Fold the description into a title-only line, or raise a partial failure as `toast.warning` with its detail (.claude/rules/sim-ui-copy.md "Toast").',
  'ascii-ellipsis':
    'Write the ellipsis character `…` in UI copy, never three dots (.claude/rules/sim-ui-copy.md).',
  'locale-format':
    'Format through the shared helpers: `formatDate`, `formatDay`, `formatRelativeTime`, `formatDateTime`, `formatCount`, `formatDuration` (`@sim/utils/formatting`) or `@/lib/core/utils/date-display`, never `toLocale*String`, `Intl.DateTimeFormat` or `date-fns` in a component (.claude/rules/sim-ui-copy.md "Wording").',
}

type CopyRule = keyof typeof FIXES
type Violation = SourceViolation<CopyRule>

/**
 * Three dots that trail a word or open an interpolation: copy. Dots that run into a name or a
 * bracket (`...rest`, `[...a]`), or that sit inside a sample's quotes, brackets, path or token
 * (`"..."`, `{ ... }`, `https://...`, `xoxb-...`), are code and stay ASCII.
 */
const ASCII_ELLIPSIS = /(?<![[{("'/:\-\s.])\.\.\.(?![\w$[{(.\]})"'])/g

function findAsciiEllipses(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const texts = stringChunks(program)
  walk(program, (node) => {
    if (node.type === 'JSXText') texts.push({ text: node.value as string, line: lineOf(node) })
  })
  for (const { text, line } of texts) {
    for (const match of text.matchAll(ASCII_ELLIPSIS)) {
      const linesBefore = text.slice(0, match.index).split('\n').length - 1
      const lineText = text.split('\n')[linesBefore].trim()
      violations.push({ rule: 'ascii-ellipsis', file, line: line + linesBefore, detail: lineText })
    }
  }
  return violations.sort((a, b) => a.line - b.line)
}

/** The one module that may build an error toast from `getUserFacingErrorMessage` by hand. */
const ERROR_TOAST_HELPER = 'apps/sim/lib/api/client/error-toast.ts'

/** Copy-bearing props whose text is read as a label, heading or notice. */
const COPY_PROPS = new Set([
  'title',
  'label',
  'description',
  'fallback',
  'disabledReason',
  'placeholder',
  'aria-label',
])

const FAILURE_WORDING = /^(?:Failed to|Could not|Unable to) /

/** `toast.error(…)` or `toastError(…)`. */
function isErrorToastCall(node: Node): boolean {
  if (node.type !== 'CallExpression') return false
  const callee = node.callee as Node
  if (callee.type === 'Identifier') return callee.name === 'toastError'
  return (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    (callee.object as Node).type === 'Identifier' &&
    (callee.object as Node).name === 'toast' &&
    (callee.property as Node).name === 'error'
  )
}

/** A caught error's raw text: `error.message`, `err.message`, `saveError.message`. */
const ERROR_BINDING = /^(?:e|err|error|cause|[a-z][A-Za-z0-9]*Error)$/

/**
 * `getUserFacingErrorMessage(error, '')`, alone or `|| undefined` (the body of `toastError`), or a
 * caught error's raw `error.message`, which shows transport text `toastError` would filter out.
 */
function isToastErrorDescription(value: Node | undefined): boolean {
  let current = unwrap(value)
  if (
    current?.type === 'MemberExpression' &&
    !current.computed &&
    (current.property as Node).name === 'message' &&
    (current.object as Node).type === 'Identifier' &&
    ERROR_BINDING.test((current.object as Node).name as string)
  ) {
    return true
  }
  if (
    current?.type === 'LogicalExpression' &&
    current.operator === '||' &&
    (current.right as Node).type === 'Identifier' &&
    (current.right as Node).name === 'undefined'
  ) {
    current = unwrap(current.left as Node)
  }
  if (current?.type !== 'CallExpression') return false
  const callee = current.callee as Node
  const args = current.arguments as Node[]
  return (
    callee.type === 'Identifier' &&
    callee.name === 'getUserFacingErrorMessage' &&
    args.length === 2 &&
    stringValue(args[1]) === ''
  )
}

function findHandRolledErrorToasts(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (!isErrorToastCall(node) || (node.callee as Node).type === 'Identifier') return
    const options = unwrap((node.arguments as Node[])[1])
    if (options?.type !== 'ObjectExpression') return
    for (const property of options.properties as Node[]) {
      if (property.type !== 'ObjectProperty' || propertyKeyName(property) !== 'description')
        continue
      if (isToastErrorDescription(property.value as Node)) {
        violations.push({
          rule: 'toast-error-helper',
          file,
          line: lineOf(node),
          detail: 'toast.error',
        })
      }
    }
  })
  return violations
}

/** Toast kinds that are title-only: only an error or warning toast carries a description. */
const TITLE_ONLY_TOASTS = new Set(['info', 'success'])

/** Variants of a plain `toast({…})` that may carry a description. */
const DESCRIBED_VARIANTS = new Set(['error', 'warning'])

function hasProperty(options: Node, name: string): Node | undefined {
  return (options.properties as Node[]).find(
    (property) => property.type === 'ObjectProperty' && propertyKeyName(property) === name
  )
}

/**
 * The toast kind a described call shows when it is title-only, or `undefined` when it may carry a
 * description: `toast.info`/`toast.success` with options, or a plain `toast({…})` whose `variant`
 * is not the literal `'error'` or `'warning'` (omitted, it is the default toast).
 */
function titleOnlyToastKind(node: Node): string | undefined {
  const callee = node.callee as Node
  const args = node.arguments as Node[]
  if (callee.type === 'Identifier' && callee.name === 'toast') {
    const options = unwrap(args[0])
    if (options?.type !== 'ObjectExpression' || !hasProperty(options, 'description')) return
    const variant = hasProperty(options, 'variant')
    const value = variant ? stringValue(unwrap(variant.value as Node)) : 'default'
    return value !== undefined && DESCRIBED_VARIANTS.has(value) ? undefined : 'toast'
  }
  if (
    callee.type !== 'MemberExpression' ||
    callee.computed ||
    (callee.object as Node).type !== 'Identifier' ||
    (callee.object as Node).name !== 'toast' ||
    !TITLE_ONLY_TOASTS.has((callee.property as Node).name as string)
  ) {
    return
  }
  const options = unwrap(args[1])
  if (options?.type !== 'ObjectExpression' || !hasProperty(options, 'description')) return
  return `toast.${(callee.property as Node).name as string}`
}

function findDescribedPlainToasts(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'CallExpression') return
    const kind = titleOnlyToastKind(node)
    if (kind) violations.push({ rule: 'toast-title-only', file, line: lineOf(node), detail: kind })
  })
  return violations
}

const OMNIBOX_PLACEHOLDER = 'Search or enter a URL'

/** Elements whose own text is a command's label, where `See …` reads `View …`. */
const COMMAND_ELEMENTS = new Set([
  'Chip',
  'ChipLink',
  'Button',
  'Link',
  'DropdownMenuItem',
  'button',
  'a',
])

/** Transactional email templates: their copy follows `constitution.md`, not the product rules. */
const EMAIL_TEMPLATES = 'apps/sim/components/emails/'

const TOAST_METHODS = new Set(['success', 'error', 'info', 'warning', 'message', 'loading'])

/** `toast(…)`, `toast.success(…)` and the other `toast.<kind>(…)`, or `toastError(…)`. */
function isToastCall(node: Node): boolean {
  if (node.type !== 'CallExpression') return false
  const callee = node.callee as Node
  if (callee.type === 'Identifier') return callee.name === 'toast' || callee.name === 'toastError'
  return (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    (callee.object as Node).type === 'Identifier' &&
    (callee.object as Node).name === 'toast' &&
    TOAST_METHODS.has((callee.property as Node).name as string)
  )
}

/** The fixed text a toast's title ends with, per branch: `'Saved.'`, `` `${n} rows copied.` ``. */
function titleEnds(node: Node | undefined): string[] {
  const current = unwrap(node)
  if (!current) return []
  if (current.type === 'ConditionalExpression') {
    return [...titleEnds(current.consequent as Node), ...titleEnds(current.alternate as Node)]
  }
  if (current.type === 'StringLiteral') return [current.value as string]
  if (current.type === 'TemplateLiteral') {
    const quasis = current.quasis as Node[]
    const tail = (quasis[quasis.length - 1].value as { cooked: string }).cooked
    return tail ? [tail] : []
  }
  return []
}

function findUiCopy(file: string, program: Node, uiModule: boolean): Violation[] {
  const violations: Violation[] = []
  const productCopy = uiModule && !file.startsWith(EMAIL_TEMPLATES)
  const flag = (node: Node, detail: string) =>
    violations.push({ rule: 'ui-copy', file, line: lineOf(node), detail })
  const checkCopy = (node: Node, prop: string, text: string) => {
    if (FAILURE_WORDING.test(text)) flag(node, `${prop} '${text}' → Couldn't …`)
    if (prop === 'placeholder' && /^Enter /.test(text)) flag(node, `placeholder '${text}'`)
    if (prop === 'placeholder' && /^(?:Select (?:an?|the) |Choose )/.test(text)) {
      flag(node, `placeholder '${text}' → Select {noun}`)
    }
    // An address bar is an omnibox, so it says it takes both: `Search or enter a URL` (sim-ui-copy.md).
    if (
      prop === 'placeholder' &&
      /^Search\b/.test(text) &&
      !/^Search \S.*…$/.test(text) &&
      text !== OMNIBOX_PLACEHOLDER
    ) {
      flag(node, `placeholder '${text}' → Search {noun}…`)
    }
    if (prop === 'title' && text.trimEnd().endsWith('?')) flag(node, `title '${text}'`)
    if (!productCopy) return
    checkWording(node, text)
    if (/^(?:label|aria-label|title)$/.test(prop) && /^See [a-z]/.test(text)) {
      flag(node, `${prop} '${text}' → View …`)
    }
    if (prop === 'title' && /^Delete selected\b/.test(text)) {
      flag(node, `title '${text}' → Delete {name} / Delete N {nouns}`)
    }
  }
  /** Wording no product copy uses, in any copy prop, JSX text or toast title. */
  const checkWording = (node: Node, text: string) => {
    if (/!$/.test(text.trimEnd()) && !/\bCopied!$/.test(text.trimEnd())) {
      flag(node, `'${text}' → no exclamation mark`)
    }
    if (/\bsuccessfully\b/i.test(text)) flag(node, `'${text}' → <Noun> <past participle>`)
    if (/^Are you sure\b/.test(text)) flag(node, `'${text}' → state the consequence`)
    if (/^Go back$/.test(text)) flag(node, `'${text}' → Back`)
    if (/^(?:Create|Add) new\b/.test(text)) flag(node, `'${text}' → New {noun}`)
  }
  walk(program, (node) => {
    if (isToastCall(node)) {
      const title = (node.arguments as Node[])[0]
      for (const end of titleEnds(title)) {
        if (end.endsWith('.')) flag(node, `toast '${end}' → no trailing period`)
      }
      if (productCopy) {
        for (const text of new Set([...titleStarts(title), ...titleEnds(title)])) {
          checkWording(node, text)
        }
      }
    }
    if (isErrorToastCall(node)) {
      for (const start of titleStarts((node.arguments as Node[])[0])) {
        if (!start.startsWith("Couldn't ")) flag(node, `error toast '${start}' → Couldn't …`)
      }
      return
    }
    if (!uiModule) return
    if (node.type === 'JSXElement' && jsxElementName(node) === 'ChipConfirmModal') {
      const text = ((node.openingElement as Node).attributes as Node[]).find(
        (attribute) => jsxAttributeName(attribute) === 'text'
      )
      walk(text, (part) => {
        const literal =
          part.type === 'StringLiteral'
            ? (part.value as string)
            : part.type === 'TemplateElement'
              ? (part.value as { cooked: string }).cooked
              : undefined
        if (literal && /\bwill be\b/.test(literal))
          flag(part, `confirm '${literal}' → present tense`)
      })
    }
    if (
      productCopy &&
      node.type === 'JSXElement' &&
      COMMAND_ELEMENTS.has(jsxElementName(node) ?? '') &&
      /^See [a-z]/.test(ownText(node))
    ) {
      flag(node, `'${ownText(node)}' → View …`)
    }
    if (node.type === 'JSXAttribute') {
      const prop = jsxAttributeName(node)
      const text = jsxAttributeText(node)
      if (prop && text !== undefined && COPY_PROPS.has(prop)) checkCopy(node, prop, text)
    } else if (node.type === 'ObjectProperty') {
      const prop = propertyKeyName(node)
      const text = stringValue(node.value)
      if (prop && text !== undefined && COPY_PROPS.has(prop)) checkCopy(node, prop, text)
    } else if (node.type === 'JSXText') {
      const text = (node.value as string).trim()
      if (FAILURE_WORDING.test(text)) flag(node, `'${text}' → Couldn't …`)
      if (/\bCopied!/.test(text)) flag(node, `'${text}' → Copied`)
      if (/^Select (?:an?|the) /.test(text)) flag(node, `'${text}' → No {noun} selected`)
      if (/^No .+ found\b/.test(text)) flag(node, `'${text}' → No matching {noun}`)
      if (productCopy) checkWording(node, text)
    } else if (node.type === 'StringLiteral' && /^Copied!$/.test(node.value as string)) {
      flag(node, "'Copied!' → Copied")
    }
  })
  return violations
}

const LOCALE_METHODS = new Set(['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'])

/**
 * `x.toLocaleString(…)`, `new Intl.DateTimeFormat(…)` and `date-fns` imports in a UI module. With
 * `hostLocaleOnly` (emcn and the shells), only a `toLocale*String()` with no arguments, which
 * formats in whatever locale the host runs, so the server and the browser can disagree.
 */
function findLocaleFormatting(
  file: string,
  program: Node,
  { hostLocaleOnly = false }: { hostLocaleOnly?: boolean } = {}
): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (hostLocaleOnly && !isCallExpression(node)) return
    if (node.type === 'ImportDeclaration') {
      const source = stringValue(node.source) ?? ''
      if (/^date-fns(?:\/|$)/.test(source)) {
        violations.push({ rule: 'locale-format', file, line: lineOf(node), detail: source })
      }
    } else if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
      const callee = unwrap(node.callee as Node)
      if (!callee || !isMemberExpression(callee) || callee.computed) return
      const method = (callee.property as Node).name as string
      if (hostLocaleOnly && (node.arguments as Node[]).length > 0) return
      if (LOCALE_METHODS.has(method)) {
        violations.push({ rule: 'locale-format', file, line: lineOf(node), detail: method })
      }
    } else if (node.type === 'NewExpression') {
      const callee = unwrap(node.callee as Node)
      if (
        callee?.type === 'MemberExpression' &&
        !callee.computed &&
        (callee.object as Node).type === 'Identifier' &&
        (callee.object as Node).name === 'Intl' &&
        (callee.property as Node).name === 'DateTimeFormat'
      ) {
        violations.push({
          rule: 'locale-format',
          file,
          line: lineOf(node),
          detail: 'Intl.DateTimeFormat',
        })
      }
    }
  })
  return violations
}

const CHECKS: Array<Check<CopyRule>> = [
  {
    wants: (f) =>
      (f.inSim && !f.test && !f.api && /\btoast(?:Error)?\b/.test(f.source)) ||
      (f.ui &&
        /Failed to |Could not |Unable to |placeholder|Copied!|title|Select (?:an?|the) |No .+ found|will be|![\s'"`<]|[Ss]uccessfully|Are you sure|\bSee [a-z]|Go back|(?:Create|Add) new/.test(
          f.source
        )),
    find: (f, program) => findUiCopy(f.path, program, f.ui),
  },
  {
    wants: (f) =>
      f.inSim &&
      !f.test &&
      f.path !== ERROR_TOAST_HELPER &&
      /getUserFacingErrorMessage|\.message\b/.test(f.source),
    find: (f, program) => findHandRolledErrorToasts(f.path, program),
  },
  {
    wants: (f) => !f.test && /\btoast(?:\.(?:info|success))?\(/.test(f.source),
    find: (f, program) => findDescribedPlainToasts(f.path, program),
  },
  {
    wants: (f) => f.ui && f.source.includes('...'),
    find: (f, program) => findAsciiEllipses(f.path, program),
  },
  {
    wants: (f) =>
      f.ui && /toLocale(?:Date|Time)?String|Intl\.DateTimeFormat|['"]date-fns/.test(f.source),
    find: (f, program) => findLocaleFormatting(f.path, program),
  },
  {
    // Shared and shell UI may pass an explicit locale, but never format in the host's.
    wants: (f) =>
      !f.ui && (f.chrome || f.styled) && /toLocale(?:Date|Time)?String\(\s*\)/.test(f.source),
    find: (f, program) => findLocaleFormatting(f.path, program, { hostLocaleOnly: true }),
  },
]

export const COPY: RuleSet<CopyRule> = { fixes: FIXES, checks: CHECKS }
