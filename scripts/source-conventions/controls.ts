/**
 * How a control behaves: whether a keyboard can reach it, why it is disabled, what its confirm
 * does, and how a search it feeds settles. Unless a rule says otherwise, it reads the app's UI
 * modules and emcn's own source (`chrome` in `core.ts`). Tests are not read.
 *
 * - `search-filter-value` (`.claude/rules/sim-url-state.md` "Debounced text inputs"): a
 *   `useDebounce(…)` in `apps/sim` whose first argument is a search term: an identifier or member
 *   path naming a search, query, term or filter (`searchQuery`, `selectorSearch.trim()`,
 *   `suggestionQuery ?? ''`). A plain trailing debounce keeps filtering by the old term for a full
 *   window after the term is cleared; `useSearchFilterValue` debounces typing and drops a clear at
 *   once. Debounced values that are not a search (`selectedLogId`, a date, a zoom scale) are not
 *   read.
 * - `confirm-contract` (`emcn-components.md` "Component catalogue"; ratcheted): the `onClick` of a
 *   JSX `confirm={{ … }}` object (written inline, or a function or `useCallback` declared in the same
 *   file) that fires `.mutate(…)` instead of returning `mutateAsync(…)`, calls the setter of a
 *   name the element's `open` reads with `false`, `null` or `undefined` (`setPendingDelete(null)`
 *   for `open={Boolean(pendingDelete)}`), or catches an error without rethrowing it. The modal
 *   shows its pending label and the error only from the returned promise, and closes itself when
 *   it resolves.
 * - `confirm-label` (`sim-ui-copy.md` "Action verbs"): the literal `label` of a `confirm={{ … }}`
 *   object that repeats its noun after a destructive verb (`'Delete account'`); the title already
 *   names the subject, so the button is the bare verb. `… all` is a scope, not a noun, and passes.
 * - `popover-panel-focus` (`emcn-components.md` "Component catalogue"): an emcn `PopoverContent`
 *   that renders a focusable control itself (`Chip`, `Button`, `ChipLink`, `a`, `button`, a field,
 *   …) without `appearance='panel'` or its own `onOpenAutoFocus`. The default appearance keeps focus out of
 *   the panel, so a keyboard cannot reach those controls. A file with a `PopoverAnchor` is a
 *   typeahead anchored to its field, which keeps focus there on purpose, and is not read.
 * - `clickable-badge` (`emcn-components.md` "Component catalogue"): a `Badge` with `onClick`. A
 *   badge renders a `<span>`, which a keyboard cannot focus or press; a command is a `Chip`, a
 *   `Button`, or a `<button>` wrapping the badge. Read in every `apps/*` and `packages/*` module.
 * - `stable-action-id` (`sim-settings-pages.md` "Header actions"): a menu or header action object
 *   (`label` beside `onSelect` or `href`) whose `label` is a ternary that flips with state
 *   (`pending ? 'Adding…' : 'Add'`) and that sets no `id`. Lists key an action by `id ?? label`,
 *   so the row remounts, and drops focus, every time the label flips. An object with a spread may
 *   get its `id` from it, and a picker option (one with a `value`) is keyed by its value; neither
 *   is counted.
 * - `disabled-reason` (`sim-styling.md` "Read-only"; ratcheted): a `Chip`, `ChipLink` or `Button`
 *   with a `disabled` that is not literal `false`, or a menu action object (`label` beside
 *   `onSelect` or `href`, not a picker option with a `value`) with a `disabled` key that is not
 *   `false`, and no `disabledReason`. A
 *   disabled control says why. Not counted: an element or object with a spread (`…disabledBy(x)`
 *   supplies the reason), a `type='submit'` control and the objects under `primaryAction`,
 *   `secondaryAction` and `confirm` (form validity, which the field errors explain), a control
 *   whose own label is a conditional on a name its `disabled` reads (`{saving ? 'Saving…' :
 *   'Save'}`: the pending label is the reason), and `loading.tsx` and `ResourceChromeFallback`,
 *   which draw inert placeholders. `DropdownMenuItem` takes no `disabledReason`, so a disabled row
 *   is a menu action object, where the key exists.
 * - `shortcut-literal` (`sim-styling.md` "One mark per verb"): a `Tooltip.Shortcut` whose `keys`
 *   is a string literal naming a modifier or Enter (`'Shift+Enter'`, `'⌘K'`, `'Enter'`). Those
 *   read differently on macOS (`⇧↵`, `⌘K`, `↵`) than elsewhere, which `formatShortcut` renders.
 *   A key with one form everywhere (`'Esc'`, `'/'`) is not counted. Also any string, template
 *   chunk or JSX text holding a macOS modifier or Delete glyph (`⌘ ⌥ ⇧ ⌃ ⌫`) in a UI, emcn,
 *   extension or desktop-window module (`'Press ⌘K to search'`), which Windows and Linux would
 *   show too. A module that calls `isMacPlatform()` or reads `navigator.platform` gives each
 *   platform its own label and is not read for glyphs; comments and tests are not read.
 * - `shortcut-letter` (`sim-styling.md` "One mark per verb"): a function that reads `metaKey`,
 *   `ctrlKey` or `hasPrimaryModifier(…)` and compares an event's `key` (or `key.toLowerCase()`) to
 *   a single letter (`(e.metaKey || e.ctrlKey) && e.key === 'a'`). That misses Shift+Z and Caps
 *   Lock (`'Z'`), non-Latin layouts and macOS Option, and takes Control on macOS;
 *   `matchesShortcut` from `@/lib/core/utils/keyboard` handles them. The modifier may be read
 *   into a local earlier in the same function (`const primary = e.metaKey || e.ctrlKey`). A
 *   modifier that is only ruled out (`!e.metaKey`, or an early return
 *   `if (e.metaKey || e.ctrlKey) return`) is not a shortcut test and is not counted.
 * - `find-shortcut-owner` (`sim-styling.md` "Find in view"): a Cmd/Ctrl+F test outside
 *   `components/find-bar/use-find-shortcut.ts`: `matchesShortcut(…, 'f')`, a `'Mod+F'` literal
 *   outside the builder's registered command (`utils/commands.ts`), or an event key compared to
 *   `'f'` in a function that reads the primary modifier. `useFindShortcut` decides which surface
 *   owns the press; a second listener opens two finds or takes the key from a field.
 * - `mouse-drag-listener` (`sim-styling.md` "The sanctioned forms", resize handle): an `addEventListener('mousemove', …)` on
 *   the document, the window or an element. A drag tracked by mouse events never moves under a
 *   finger or a pen; `pointermove` with `pointerup` and `pointercancel` tracks all three. A lone
 *   `mouseup` that ends a mouse-started interaction (a shift-select lock, a cell drag begun by
 *   `onMouseDown`) tracks no movement and is not counted.
 * - `ime-key-guard` (`emcn-components.md` "Keyboard"): a read of `.isComposing`, or a `.keyCode`
 *   compared to `229`, outside `isImeKeyEvent` (`packages/emcn/src/lib/keyboard.ts`), in `apps/sim`
 *   and emcn's own source. Safari sends the Enter that commits a composition after
 *   `compositionend`, with `isComposing` false and `keyCode` 229, so a guard on `isComposing`
 *   alone submits half-typed Japanese, Chinese or Korean text. An `InputEvent` narrowed by
 *   `instanceof InputEvent` has no key code and is not counted.
 * - `active-aria-current` (`emcn-components.md` "Component catalogue"): a `ChipLink` or `Link` given
 *   `active` (anything but `active={false}`) with no `aria-current`. `active` only paints the
 *   current page's link; `aria-current='page'` (`active ? 'page' : undefined`) tells assistive tech
 *   the same. A wrapper that renders the link (`SidebarNavChip`) is caught at its inner `ChipLink`,
 *   so its callers are not read.
 */
import {
  attributeExpression,
  attributeNamed,
  type Check,
  FUNCTION_NODES,
  hasSpreadAttribute,
  importBindings,
  isCallExpression,
  isMemberExpression,
  jsxAttributeName,
  jsxAttributeText,
  jsxElementName,
  lineOf,
  type Node,
  propertyKeyName,
  type RuleSet,
  type SourceFile,
  stringValue,
  unwrap,
  type Violation as SourceViolation,
  walk,
} from './core'

const FIXES = {
  'search-filter-value':
    'Settle the term with `useSearchFilterValue(term, SEARCH_DEBOUNCE_MS)` (`@/hooks/use-search-filter-value`; add `.trim()` when the term is untrimmed) instead of `useDebounce`, so clearing the search drops the old results at once instead of a full debounce window later (.claude/rules/sim-url-state.md "Debounced text inputs").',
  'confirm-contract':
    'Return the promise from `confirm.onClick` (`() => remove.mutateAsync(id)`): the modal shows the pending label, shows a failure inline, and closes itself on success. Never `.mutate(…)` there, never close or clear its own target there (teardown goes in `onOpenChange`), and never catch the error without rethrowing it (.claude/rules/emcn-components.md "Component catalogue").',
  'confirm-label':
    "Make the confirm label the bare verb (`'Delete'`, `'Remove'`, `'Revoke'`): the title already names the subject (.claude/rules/sim-ui-copy.md \"Action verbs\").",
  'popover-panel-focus':
    'Give the popover `appearance=\'panel\'`, which moves focus into the panel on open and back to the trigger on close, so a keyboard reaches its controls; or build the list as a `DropdownMenu` (.claude/rules/emcn-components.md "Component catalogue").',
  'clickable-badge':
    'A badge is a `<span>` that a keyboard cannot focus or press: make the command a `Chip` (or an icon `Button` with `aria-label`), or a `<button>` wrapping the badge where the badge look is the point; a `Badge` alone is status (.claude/rules/emcn-components.md "Component catalogue").',
  'stable-action-id':
    "Give the action a stable `id` (`id: 'verify'`): lists key an action by `id ?? label`, so a label that flips (`'Verify'` → `'Checking…'`) remounts the row and drops its focus (.claude/rules/sim-settings-pages.md \"Header actions\").",
  'shortcut-literal':
    'Build the hint with `formatShortcut` from `@/lib/core/utils/platform` (`formatShortcut(\'Enter\', { shift: true, primary: false })`), which shows `⇧↵` on macOS and `Shift+Enter` elsewhere; never hard-code a modifier or Enter (.claude/rules/sim-styling.md "One mark per verb").',
  'shortcut-letter':
    "Match the key with `matchesShortcut(event, 'a')` (`{ shift: true }` / `{ alt: true }` for a chord) from `@/lib/core/utils/keyboard`: it takes the platform's primary modifier and matches Shift+Z, Caps Lock, non-Latin layouts and macOS Option, which a raw `event.key === 'a'` misses (.claude/rules/sim-styling.md \"One mark per verb\").",
  'find-shortcut-owner':
    'Open the find through `useFindShortcut` (`@/app/workspace/[workspaceId]/components/find-bar`; `surfaceRef` for a full-page surface, `containerRef` for a scoped one), which decides which surface owns Cmd/Ctrl+F; never test for the key yourself (.claude/rules/sim-styling.md "Find in view").',
  'mouse-drag-listener':
    'A pane\'s resize handle is emcn `PanelResizer`; any other drag tracks pointer events: start it from `onPointerDown` (skip `e.button !== 0`), follow `pointermove`, and end it on both `pointerup` and `pointercancel`, with `touch-none` on the handle so a finger drags instead of scrolling. `use-details-panel-resize.ts` is the model (.claude/rules/sim-styling.md "The sanctioned forms").',
  'ime-key-guard':
    'Test the key with `isImeKeyEvent(event)` from `@sim/emcn` (a React or native event): it reads both `isComposing` and Safari\'s `keyCode` 229, so the Enter or Space that commits an input method\'s text never submits or commits the field (.claude/rules/emcn-components.md "Keyboard").',
  'disabled-reason':
    "Say why the control is disabled: `disabledReason` on the `Chip`/`ChipLink`/`Button`, or the `disabledReason` key (or `...disabledBy(reason)`) on the menu action. A pending label on the same condition (`saving ? 'Saving…' : 'Save'`) already says why (.claude/rules/sim-styling.md \"Read-only\").",
  'active-aria-current':
    'Pair `active` with `aria-current={active ? \'page\' : undefined}` on the link, so assistive tech hears which page is current, not only sees it (.claude/rules/emcn-components.md "Component catalogue").',
}

type ControlsRule = keyof typeof FIXES
type Violation = SourceViolation<ControlsRule>

/** `disabled={false}` and `disabled: false`: present, but never disabled. */
function isLiteralFalse(node: Node | undefined): boolean {
  return node?.type === 'BooleanLiteral' && node.value === false
}

/** Every identifier and property name an expression reads. */
function namesRead(node: Node | undefined): Set<string> {
  const names = new Set<string>()
  walk(node, (current) => {
    if (current.type === 'Identifier') names.add(current.name as string)
  })
  return names
}

function objectProperty(object: Node, name: string): Node | undefined {
  return (object.properties as Node[]).find(
    (property) =>
      (property.type === 'ObjectProperty' || property.type === 'ObjectMethod') &&
      propertyKeyName(property) === name
  )
}

function hasSpreadProperty(object: Node): boolean {
  return (object.properties as Node[]).some((property) => property.type === 'SpreadElement')
}

/** A menu or header action: an object pairing a `label` with `onSelect` or `href`. */
function isActionObject(object: Node): boolean {
  return (
    objectProperty(object, 'label') !== undefined &&
    (objectProperty(object, 'onSelect') !== undefined ||
      objectProperty(object, 'href') !== undefined)
  )
}

/** A search-like name part: `term` must end its word, so `terminal` is not one. */
const SEARCH_TERM = /(?:[Ss]earch|[Qq]uery|[Tt]erm|[Ff]ilter(?!s))(?![a-z])/

/** Calls that keep a term the same term: `.trim()`, `.toLowerCase()`. */
const TERM_PRESERVING_CALLS = new Set(['trim', 'trimStart', 'trimEnd', 'toLowerCase'])

/** Whether a debounced value is a search term: `q`, `x.search`, `term.trim()`, `query ?? ''`. */
function isSearchTerm(node: Node | undefined): boolean {
  const current = unwrap(node)
  if (!current) return false
  if (isCallExpression(current)) {
    const callee = unwrap(current.callee as Node)
    const method =
      callee && isMemberExpression(callee) ? ((callee.property as Node).name as string) : undefined
    return (
      method !== undefined &&
      TERM_PRESERVING_CALLS.has(method) &&
      isSearchTerm(callee?.object as Node)
    )
  }
  if (current.type === 'LogicalExpression') return isSearchTerm(current.left as Node)
  if (current.type === 'Identifier') return SEARCH_TERM.test(current.name as string)
  if (isMemberExpression(current) && !current.computed) {
    return (
      SEARCH_TERM.test((current.property as Node).name as string) ||
      isSearchTerm(current.object as Node)
    )
  }
  return false
}

function findSearchDebounces(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (!isCallExpression(node)) return
    const callee = unwrap(node.callee as Node)
    if (callee?.type !== 'Identifier' || callee.name !== 'useDebounce') return
    if (!isSearchTerm((node.arguments as Node[])[0])) return
    violations.push({
      rule: 'search-filter-value',
      file,
      line: lineOf(node),
      detail: 'useDebounce',
    })
  })
  return violations
}

/** A function the file declares under `name`: a declaration, or a const arrow or `useCallback`. */
function localFunction(program: Node, name: string): Node | undefined {
  let found: Node | undefined
  walk(program, (node) => {
    if (found) return
    if (node.type === 'FunctionDeclaration' && (node.id as Node | null)?.name === name) {
      found = node
      return
    }
    if (node.type !== 'VariableDeclarator') return
    const id = node.id as Node
    if (id.type !== 'Identifier' || id.name !== name) return
    let init = unwrap(node.init as Node | undefined)
    if (init && isCallExpression(init)) {
      const callee = unwrap(init.callee as Node)
      const hook =
        callee?.type === 'Identifier' ? callee.name : callee && (callee.property as Node)?.name
      init = hook === 'useCallback' ? unwrap((init.arguments as Node[])[0]) : undefined
    }
    if (init && FUNCTION_NODES.has(init.type)) found = init
  })
  return found
}

/** What `confirm.onClick` runs: the inline function, or the local function it names. */
function confirmHandler(program: Node, confirm: Node): Node | undefined {
  const property = objectProperty(confirm, 'onClick')
  if (!property) return undefined
  if (property.type === 'ObjectMethod') return property
  const value = unwrap(property.value as Node)
  if (!value) return undefined
  if (FUNCTION_NODES.has(value.type)) return value
  return value.type === 'Identifier' ? localFunction(program, value.name as string) : undefined
}

/** Walks a function's own body, not the bodies of functions declared inside it. */
function walkOwnBody(fn: Node, visit: (node: Node) => void): void {
  const step = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) step(child)
      return
    }
    const current = node as Node
    if (typeof current.type === 'string') {
      if (FUNCTION_NODES.has(current.type)) return
      visit(current)
    }
    for (const [key, value] of Object.entries(current)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra') continue
      step(value)
    }
  }
  step(fn.body)
}

/** A `catch` that neither rethrows nor returns a rejection: the failure never reaches the modal. */
function swallows(handler: Node): boolean {
  let surfaces = false
  walkOwnBody(handler, (node) => {
    if (node.type === 'ThrowStatement') surfaces = true
    if (node.type === 'ReturnStatement' && node.argument) {
      const argument = unwrap(node.argument as Node)
      const callee =
        argument && isCallExpression(argument) ? unwrap(argument.callee as Node) : undefined
      if (
        callee &&
        isMemberExpression(callee) &&
        (callee.object as Node).type === 'Identifier' &&
        (callee.object as Node).name === 'Promise' &&
        (callee.property as Node).name === 'reject'
      ) {
        surfaces = true
      }
    }
  })
  return !surfaces
}

const CLOSING_ARGUMENTS = new Set(['BooleanLiteral', 'NullLiteral'])

function isClosingArgument(node: Node | undefined): boolean {
  const current = unwrap(node)
  if (!current) return false
  if (current.type === 'Identifier') return current.name === 'undefined'
  return CLOSING_ARGUMENTS.has(current.type) && current.value !== true
}

/** `confirm-contract` hits in one `confirm.onClick`: `.mutate(`, a self-close, a swallowed catch. */
function contractBreaches(handler: Node, openSetters: Set<string>): string[] {
  const breaches: string[] = []
  walk(handler.body, (node) => {
    if (!isCallExpression(node)) return
    const callee = unwrap(node.callee as Node)
    if (!callee) return
    if (isMemberExpression(callee) && (callee.property as Node).name === 'mutate') {
      breaches.push('.mutate(')
    } else if (
      callee.type === 'Identifier' &&
      openSetters.has(callee.name as string) &&
      isClosingArgument((node.arguments as Node[])[0])
    ) {
      breaches.push(`${callee.name}(…)`)
    }
  })
  walkOwnBody(handler, (node) => {
    if (node.type === 'TryStatement' && node.handler && swallows(node.handler as Node)) {
      breaches.push('catch')
    }
  })
  return breaches
}

/** Setters of the names an element's `open` reads: `open={Boolean(target)}` → `setTarget`. */
function openSetters(element: Node): Set<string> {
  const open = attributeNamed(element, 'open')
  const setters = new Set<string>()
  for (const name of namesRead(open && attributeExpression(open))) {
    setters.add(`set${name.charAt(0).toUpperCase()}${name.slice(1)}`)
  }
  return setters
}

/** A destructive verb followed by the noun the title already names; `… all` is a scope. */
const NOUN_CONFIRM_LABEL = /^(?:Delete|Remove|Revoke|Disconnect|Leave) (?!all$)\w/

function findConfirmContracts(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const attribute = attributeNamed(node, 'confirm')
    const confirm = attribute && attributeExpression(attribute)
    if (confirm?.type !== 'ObjectExpression') return
    const label = objectProperty(confirm, 'label')
    const labelText = label?.type === 'ObjectProperty' ? stringValue(label.value) : undefined
    if (labelText && NOUN_CONFIRM_LABEL.test(labelText)) {
      violations.push({
        rule: 'confirm-label',
        file,
        line: lineOf(label as Node),
        detail: labelText,
      })
    }
    const handler = confirmHandler(program, confirm)
    if (!handler) return
    for (const breach of contractBreaches(handler, openSetters(node))) {
      violations.push({ rule: 'confirm-contract', file, line: lineOf(handler), detail: breach })
    }
  })
  return violations
}

/** Elements a keyboard focuses: emcn commands and fields, and their native forms. */
const FOCUSABLE_ELEMENTS = new Set([
  'a',
  'button',
  'input',
  'select',
  'textarea',
  'Link',
  'Chip',
  'ChipLink',
  'Button',
  'ChipInput',
  'ChipTextarea',
  'ChipDropdown',
  'ChipCombobox',
  'ChipSwitch',
  'Checkbox',
  'CheckboxRow',
  'Switch',
])

function findPopoverFocus(file: string, program: Node): Violation[] {
  const imports = importBindings(program)
  if (imports.has('PopoverAnchor')) return []
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const name = jsxElementName(node)
    if (!name || imports.get(name)?.imported !== 'PopoverContent') return
    if (hasSpreadAttribute(node) || attributeNamed(node, 'onOpenAutoFocus')) return
    const appearance = attributeNamed(node, 'appearance')
    if (
      appearance &&
      jsxAttributeText(appearance) !== 'default' &&
      jsxAttributeText(appearance) !== 'tooltip'
    )
      return
    let focusable: string | undefined
    walk(node.children, (child) => {
      if (focusable || child.type !== 'JSXElement') return
      const childName = jsxElementName(child)
      const resolved = childName && (imports.get(childName)?.imported ?? childName)
      if (resolved && FOCUSABLE_ELEMENTS.has(resolved)) focusable = childName
    })
    if (focusable) {
      violations.push({
        rule: 'popover-panel-focus',
        file,
        line: lineOf(node),
        detail: `<${name}> renders <${focusable}>`,
      })
    }
  })
  return violations
}

function findClickableBadges(file: string, program: Node): Violation[] {
  const imports = importBindings(program)
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const name = jsxElementName(node)
    if (!name || (imports.get(name)?.imported ?? name) !== 'Badge') return
    if (attributeNamed(node, 'onClick')) {
      violations.push({ rule: 'clickable-badge', file, line: lineOf(node), detail: `<${name}>` })
    }
  })
  return violations
}

/** A label that flips with state: either arm of a ternary (`pending ? 'Adding…' : 'Add'`). */
function isChangingLabel(node: Node | undefined): boolean {
  return unwrap(node)?.type === 'ConditionalExpression'
}

function findUnstableActionIds(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'ObjectExpression' || !isActionObject(node) || hasSpreadProperty(node)) return
    if (objectProperty(node, 'id') || objectProperty(node, 'value')) return
    const label = objectProperty(node, 'label') as Node
    if (label.type !== 'ObjectProperty' || !isChangingLabel(label.value as Node)) return
    violations.push({ rule: 'stable-action-id', file, line: lineOf(label), detail: 'label' })
  })
  return violations
}

const REASON_COMPONENTS = new Set(['Chip', 'ChipLink', 'Button'])

/** Object props whose `disabled` is form validity, which the field errors explain. */
const FORM_ACTION_KEYS = new Set(['primaryAction', 'secondaryAction', 'confirm'])

/** Files that draw inert placeholders: route loaders and the shared resource chrome fallback. */
const PLACEHOLDER_MODULE = /(?:^|\/)loading\.tsx$|\/resource-chrome-fallback\//

/** A pending label on the disabled condition: `{saving ? 'Saving…' : 'Save'}` beside `disabled={saving}`. */
function labelExplains(label: Node | undefined, disabled: Set<string>): boolean {
  let explains = false
  walk(label, (node) => {
    if (explains) return
    if (node.type !== 'ConditionalExpression' && node.type !== 'LogicalExpression') return
    const test = (node.type === 'ConditionalExpression' ? node.test : node.left) as Node
    for (const name of namesRead(test)) if (disabled.has(name)) explains = true
  })
  return explains
}

/** The objects passed as a modal's form action: `primaryAction={{ … }}`, `confirm: { … }`. */
function formActionObjects(program: Node): Set<Node> {
  const objects = new Set<Node>()
  walk(program, (node) => {
    let key: string | undefined
    let value: Node | undefined
    if (node.type === 'JSXAttribute') {
      key = jsxAttributeName(node)
      value = attributeExpression(node)
    } else if (node.type === 'ObjectProperty') {
      key = propertyKeyName(node)
      value = unwrap(node.value as Node)
    }
    if (key && FORM_ACTION_KEYS.has(key) && value?.type === 'ObjectExpression') objects.add(value)
  })
  return objects
}

function findMissingDisabledReasons(file: string, program: Node): Violation[] {
  const imports = importBindings(program)
  const formActions = formActionObjects(program)
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type === 'JSXElement') {
      const name = jsxElementName(node)
      if (!name || !REASON_COMPONENTS.has(imports.get(name)?.imported ?? name)) return
      const disabled = attributeNamed(node, 'disabled')
      if (!disabled || isLiteralFalse(attributeExpression(disabled))) return
      if (hasSpreadAttribute(node) || attributeNamed(node, 'disabledReason')) return
      const type = attributeNamed(node, 'type')
      if (type && jsxAttributeText(type) === 'submit') return
      if (labelExplains(node.children as unknown as Node, namesRead(attributeExpression(disabled))))
        return
      violations.push({ rule: 'disabled-reason', file, line: lineOf(node), detail: `<${name}>` })
      return
    }
    if (node.type !== 'ObjectExpression' || formActions.has(node) || !isActionObject(node)) return
    const disabled = objectProperty(node, 'disabled')
    if (disabled?.type !== 'ObjectProperty' || isLiteralFalse(unwrap(disabled.value as Node)))
      return
    if (hasSpreadProperty(node) || objectProperty(node, 'disabledReason')) return
    // A picker option (it carries a `value`) is a choice in a list, not a menu action.
    if (objectProperty(node, 'value')) return
    const label = objectProperty(node, 'label') as Node
    if (labelExplains(label.value as Node, namesRead(disabled.value as Node))) return
    violations.push({ rule: 'disabled-reason', file, line: lineOf(disabled), detail: 'action' })
  })
  return violations
}

/** A modifier, or Enter, written into a hint: the forms `formatShortcut` renders per platform. */
const PLATFORM_KEY = /\b(?:Shift|Ctrl|Control|Cmd|Command|Alt|Option|Meta|Enter|Return)\b|[⌘⇧⌥⌃↵⏎]/

/** A modifier or Delete as only macOS writes it; Windows and Linux spell them out. */
const MAC_KEY_GLYPH = /[⌘⌥⇧⌃⌫]/

/**
 * A module that asks which platform it runs on, and so can give each platform its own label, as
 * the desktop shortcut picker and the extension's focus hint do.
 */
const READS_PLATFORM = /\bisMacPlatform\(|\bnavigator\.platform\b/

/** UI, emcn and shell modules that may hold a glyph and never ask which platform they run on. */
function readsShortcutGlyphs(file: SourceFile): boolean {
  return (
    (file.chrome || file.shell) &&
    !file.test &&
    MAC_KEY_GLYPH.test(file.source) &&
    !READS_PLATFORM.test(file.source)
  )
}

function findShortcutLiterals(file: string, program: Node, readsGlyphs: boolean): Violation[] {
  const violations: Violation[] = []
  /** The literals a `Tooltip.Shortcut` hint already reported, so a glyph in one counts once. */
  const reported = new Set<Node>()
  walk(program, (node) => {
    if (node.type !== 'JSXElement' || jsxElementName(node) !== 'Tooltip.Shortcut') return
    const keys = attributeNamed(node, 'keys')
    const text = keys && jsxAttributeText(keys)
    if (text && PLATFORM_KEY.test(text)) {
      walk(keys, (literal) => reported.add(literal))
      violations.push({ rule: 'shortcut-literal', file, line: lineOf(node), detail: text })
    }
  })
  if (!readsGlyphs) return violations
  walk(program, (node) => {
    if (reported.has(node)) return
    const text =
      node.type === 'StringLiteral' || node.type === 'JSXText'
        ? (node.value as string)
        : node.type === 'TemplateElement'
          ? (node.value as { raw: string }).raw
          : undefined
    if (text && MAC_KEY_GLYPH.test(text))
      violations.push({ rule: 'shortcut-literal', file, line: lineOf(node), detail: text.trim() })
  })
  return violations.sort((a, b) => a.line - b.line)
}

const SHORTCUT_MODIFIERS = new Set(['metaKey', 'ctrlKey'])
const SINGLE_LETTER = /^[a-zA-Z]$/
const EQUALITY_OPERATORS = new Set(['===', '!==', '==', '!='])
const FIND_SHORTCUT_OWNER = /\/components\/find-bar\/use-find-shortcut\.ts$/
const REGISTERED_COMMANDS = /\/utils\/commands\.ts$/

/** The event key a comparison reads: `e.key`, `e.key.toLowerCase()`, or a local named `key`. */
function isEventKey(node: Node | undefined, allowLocal: boolean): boolean {
  const current = unwrap(node)
  if (!current) return false
  if (allowLocal && current.type === 'Identifier') return current.name === 'key'
  if (isCallExpression(current)) {
    const callee = unwrap(current.callee as Node)
    return Boolean(
      callee &&
      isMemberExpression(callee) &&
      ['toLowerCase', 'toUpperCase'].includes((callee.property as Node).name as string) &&
      isEventKey(callee.object as Node, false)
    )
  }
  return isMemberExpression(current) && (current.property as Node).name === 'key'
}

/** The letter an equality test compares an event key to, or undefined. */
function comparedLetter(node: Node, allowLocal: boolean): string | undefined {
  if (node.type !== 'BinaryExpression' || !EQUALITY_OPERATORS.has(node.operator as string)) {
    return undefined
  }
  for (const [keySide, literalSide] of [
    [node.left, node.right],
    [node.right, node.left],
  ] as Array<[Node, Node]>) {
    const letter = stringValue(literalSide)
    if (letter && SINGLE_LETTER.test(letter) && isEventKey(keySide, allowLocal)) return letter
  }
  return undefined
}

/** A read of the primary modifier: `e.metaKey`, `e.ctrlKey`, `hasPrimaryModifier(e)`. */
function isModifierRead(node: Node): boolean {
  if (isMemberExpression(node)) {
    return SHORTCUT_MODIFIERS.has((node.property as Node).name as string)
  }
  if (isCallExpression(node)) {
    const callee = unwrap(node.callee as Node)
    return callee?.type === 'Identifier' && callee.name === 'hasPrimaryModifier'
  }
  return false
}

/** Whether a statement does nothing but return (`return`, `return true`, `{ return }`). */
function onlyReturns(node: Node | undefined): boolean {
  if (node?.type === 'ReturnStatement') return true
  const body = node?.type === 'BlockStatement' ? (node.body as Node[]) : []
  return body.length === 1 && body[0].type === 'ReturnStatement'
}

/**
 * `if (e.metaKey || e.ctrlKey) return`: an early return that rules the modifier out, so the key
 * tests after it are unmodified. A test that also compares a letter is a shortcut, not a guard.
 */
function isModifierGuard(node: Node): boolean {
  if (node.type !== 'IfStatement' || node.alternate || !onlyReturns(node.consequent as Node)) {
    return false
  }
  let comparesLetter = false
  walk(node.test, (current) => {
    if (comparedLetter(current, true)) comparesLetter = true
  })
  return !comparesLetter
}

interface ModifierScope {
  /**
   * Reads the primary modifier other than to rule it out (`!e.metaKey`, or an early-return guard
   * `if (e.metaKey || e.ctrlKey) return`).
   */
  readsModifier: boolean
  /** Reads it at all, a guard such as `if (!hasPrimaryModifier(e)) return` included. */
  mentionsModifier: boolean
  letters: Node[]
}

/**
 * How one function (or the module's top level) reads the primary modifier, and the letter
 * comparisons it holds. Nested functions are their own scope and are not entered, so a handler
 * that reads `metaKey` does not taint a sibling that tests an unmodified key.
 */
function scanScope(root: Node): ModifierScope {
  let readsModifier = false
  let mentionsModifier = false
  const letters: Node[] = []
  const visit = (node: unknown, negated: boolean, guarded: boolean) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) visit(child, false, guarded)
      return
    }
    const current = node as Node
    if (typeof current.type !== 'string') return
    if (current !== root && FUNCTION_NODES.has(current.type)) return
    if (isModifierRead(current)) {
      mentionsModifier = true
      if (!negated && !guarded) readsModifier = true
    }
    if (comparedLetter(current, true)) letters.push(current)
    const negates = current.type === 'UnaryExpression' && current.operator === '!'
    const guardTest = isModifierGuard(current) ? current.test : undefined
    for (const [key, value] of Object.entries(current)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra') continue
      visit(value, negates, guarded || value === guardTest)
    }
  }
  visit(root, false, false)
  return { readsModifier, mentionsModifier, letters }
}

/** The module's top level, then each function, as {@link scanScope} sees them. */
function modifierScopes(program: Node): ModifierScope[] {
  const scopes = [scanScope(program)]
  walk(program, (node) => {
    if (FUNCTION_NODES.has(node.type)) scopes.push(scanScope(node))
  })
  return scopes
}

function findRawLetterShortcuts(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const { readsModifier, letters } of modifierScopes(program)) {
    if (!readsModifier) continue
    for (const comparison of letters) {
      violations.push({
        rule: 'shortcut-letter',
        file,
        line: lineOf(comparison),
        detail: `key === '${comparedLetter(comparison, true)}'`,
      })
    }
  }
  return violations
}

function findFindShortcuts(file: string, program: Node): Violation[] {
  if (FIND_SHORTCUT_OWNER.test(file)) return []
  const violations: Violation[] = []
  const report = (node: Node, detail: string) => {
    violations.push({ rule: 'find-shortcut-owner', file, line: lineOf(node), detail })
  }
  walk(program, (node) => {
    if (isCallExpression(node)) {
      const callee = unwrap(node.callee as Node)
      const letter = stringValue((node.arguments as Node[])[1])
      if (callee?.type === 'Identifier' && callee.name === 'matchesShortcut' && letter) {
        if (letter.toLowerCase() === 'f') report(node, `matchesShortcut(…, '${letter}')`)
      }
    }
    const text = stringValue(node)
    if (
      text !== undefined &&
      /^mod\+f$/i.test(text.replace(/\s/g, '')) &&
      !REGISTERED_COMMANDS.test(file)
    ) {
      report(node, `'${text}'`)
    }
  })
  for (const { mentionsModifier, letters } of modifierScopes(program)) {
    if (!mentionsModifier) continue
    for (const test of letters) {
      if (comparedLetter(test, true)?.toLowerCase() === 'f') report(test, "key === 'f'")
    }
  }
  return violations.sort((a, b) => a.line - b.line)
}

/** Each `addEventListener('mousemove', …)`, however its target is reached. */
function findMouseDragListeners(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (!isCallExpression(node)) return
    const callee = unwrap(node.callee as Node)
    if (!callee || !isMemberExpression(callee) || callee.computed) return
    if ((callee.property as Node).name !== 'addEventListener') return
    if (stringValue((node.arguments as Node[])[0]) !== 'mousemove') return
    violations.push({
      rule: 'mouse-drag-listener',
      file,
      line: lineOf(node),
      detail: "addEventListener('mousemove')",
    })
  })
  return violations
}

const IME_HELPER_MODULE = 'packages/emcn/src/lib/keyboard.ts'

function isNamedMember(node: Node | undefined, name: string): boolean {
  const member = unwrap(node)
  if (!member || !isMemberExpression(member) || member.computed) return false
  return (member.property as Node).type === 'Identifier' && (member.property as Node).name === name
}

/** `.isComposing` reads on a name an enclosing `x instanceof InputEvent &&` narrowed. */
function inputEventReads(program: Node): Set<Node> {
  const narrowed = new Set<Node>()
  walk(program, (node) => {
    if (node.type !== 'LogicalExpression' || node.operator !== '&&') return
    const test = unwrap(node.left as Node)
    if (
      test?.type !== 'BinaryExpression' ||
      test.operator !== 'instanceof' ||
      (test.right as Node).type !== 'Identifier' ||
      (test.right as Node).name !== 'InputEvent' ||
      (test.left as Node).type !== 'Identifier'
    ) {
      return
    }
    const name = (test.left as Node).name
    walk(node.right, (inner) => {
      if (
        isNamedMember(inner, 'isComposing') &&
        (inner.object as Node).type === 'Identifier' &&
        (inner.object as Node).name === name
      ) {
        narrowed.add(inner)
      }
    })
  })
  return narrowed
}

function findImeGuards(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const narrowed = inputEventReads(program)
  walk(program, (node) => {
    if (isNamedMember(node, 'isComposing') && !narrowed.has(node)) {
      violations.push({ rule: 'ime-key-guard', file, line: lineOf(node), detail: '.isComposing' })
      return
    }
    if (node.type !== 'BinaryExpression' || !EQUALITY_OPERATORS.has(node.operator as string)) return
    const sides = [node.left as Node, node.right as Node]
    if (
      sides.some((side) => isNamedMember(side, 'keyCode')) &&
      sides.some((side) => unwrap(side)?.type === 'NumericLiteral' && unwrap(side)?.value === 229)
    ) {
      violations.push({ rule: 'ime-key-guard', file, line: lineOf(node), detail: 'keyCode 229' })
    }
  })
  return violations.sort((a, b) => a.line - b.line)
}

/** The links whose `active` paints the current page. */
const CURRENT_PAGE_LINKS = new Set(['ChipLink', 'Link'])

/** A `ChipLink` or `Link` marked `active` that never says so with `aria-current`. */
function findActiveWithoutAriaCurrent(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const name = jsxElementName(node)
    if (!name || !CURRENT_PAGE_LINKS.has(name)) return
    const active = attributeNamed(node, 'active')
    if (!active || isLiteralFalse(attributeExpression(active))) return
    if (attributeNamed(node, 'aria-current')) return
    violations.push({
      rule: 'active-aria-current',
      file,
      line: lineOf(node),
      detail: `<${name} active> without aria-current`,
    })
  })
  return violations
}

const CHECKS: Array<Check<ControlsRule>> = [
  {
    wants: (f) => f.inSim && !f.test && /\buseDebounce\b/.test(f.source),
    find: (f, program) => findSearchDebounces(f.path, program),
  },
  {
    wants: (f) => f.chrome && f.tsx && /\bconfirm=\{\{/.test(f.source),
    find: (f, program) => findConfirmContracts(f.path, program),
  },
  {
    wants: (f) => f.chrome && f.tsx && f.source.includes('PopoverContent'),
    find: (f, program) => findPopoverFocus(f.path, program),
  },
  {
    wants: (f) => !f.test && f.tsx && /\bBadge\b/.test(f.source),
    find: (f, program) => findClickableBadges(f.path, program),
  },
  {
    wants: (f) => f.chrome && /\blabel:/.test(f.source) && /\b(?:onSelect|href)\b/.test(f.source),
    find: (f, program) => findUnstableActionIds(f.path, program),
  },
  {
    wants: (f) => f.chrome && !PLACEHOLDER_MODULE.test(f.path) && /\bdisabled\b/.test(f.source),
    find: (f, program) => findMissingDisabledReasons(f.path, program),
  },
  {
    wants: (f) =>
      !f.test && ((f.tsx && f.source.includes('Tooltip.Shortcut')) || readsShortcutGlyphs(f)),
    find: (f, program) => findShortcutLiterals(f.path, program, readsShortcutGlyphs(f)),
  },
  {
    wants: (f) => f.ui && /\b(?:metaKey|ctrlKey|hasPrimaryModifier)\b/.test(f.source),
    find: (f, program) => findRawLetterShortcuts(f.path, program),
  },
  {
    wants: (f) =>
      f.ui &&
      /\b(?:metaKey|ctrlKey|hasPrimaryModifier|matchesShortcut)\b|mod\s*\+\s*f/i.test(f.source),
    find: (f, program) => findFindShortcuts(f.path, program),
  },
  {
    wants: (f) => f.chrome && f.source.includes('mousemove'),
    find: (f, program) => findMouseDragListeners(f.path, program),
  },
  {
    wants: (f) =>
      (f.inSim || f.path.startsWith('packages/emcn/src/')) &&
      !f.test &&
      f.path !== IME_HELPER_MODULE &&
      /\bisComposing\b|\b229\b/.test(f.source),
    find: (f, program) => findImeGuards(f.path, program),
  },
  {
    wants: (f) =>
      f.chrome && f.tsx && /\bactive\b/.test(f.source) && /<(?:Chip)?Link\b/.test(f.source),
    find: (f, program) => findActiveWithoutAriaCurrent(f.path, program),
  },
]

export const CONTROLS: RuleSet<ControlsRule> = { fixes: FIXES, checks: CHECKS }
