/**
 * How UI is assembled: emcn parts over hand-built ones, the props a component or hook declares,
 * and the keys a settings sub-view puts in the URL. Unless a rule says otherwise, it reads the
 * app's UI modules (`UI_MODULE` in `core.ts`); the chrome rules (`native-title`, `icon-only-label`,
 * `tooltip-repeats-label`, `loading-state`, `action-icon`, `destructive-item`) also read emcn's own
 * source (`packages/emcn/src`), and `native-title`, `icon-only-label` and `tooltip-repeats-label`
 * the extension and desktop shells.
 * Tests are not read.
 *
 * - `inline-props` (`.claude/rules/sim-components.md`, `sim-hooks.md` "Rules" 1; ratcheted):
 *   an `apps/sim` component (a PascalCase function in a `.tsx` file) or hook (`use*`) types its
 *   first parameter with an inline object type (`({ id }: { id: string })`) instead of a named
 *   `…Props` interface or type. Review bots flag every new one, so it fails here first.
 * - `subview-key-literal` (`sim-settings-pages.md` "Detail sub-views"): a `useSettingsSubview({…})`
 *   call in `apps/sim` whose `idParam` or `createParam` is a string or template literal. The key is
 *   a constant in the feature's `search-params.ts`, so the list, its links and any server read
 *   share one spelling.
 * - `legacy-field` (`emcn-components.md`): an `Input`, `Textarea` or `Combobox` import from
 *   `@sim/emcn` outside the workflow canvas (`w/[workflowId]/`) and its read-only preview
 *   (`w/components/preview/`), in `apps/sim` and the extension and desktop shells. Everywhere else
 *   the field is the chip family (`ChipInput`, `ChipTextarea`, `ChipDropdown`/`ChipCombobox`).
 * - `auth-ui-alias` (`sim-styling.md` "Auth pages"): an `@sim/auth-ui` import bound under another
 *   name (`AuthButton as Chip`), anywhere. The page then reads as emcn: its props are guessed
 *   from the wrong component, and the emcn rules (`native-title`, `icon-only-label`), which
 *   key on `Chip`, read auth parts as emcn ones.
 * - `native-title` (`sim-styling.md` "Never"): a `title=` on a DOM element, or on a `Chip`,
 *   `ChipLink`, `Button` or `Link`, which hand it to theirs. `iframe`, `abbr`, `link`, `style`
 *   and `meta` are exempt: there the attribute is the name or the content. So is an `img` title
 *   with no text of the code's own (`title={attrs.title}`): it renders the document's title, such
 *   as a markdown image's; a literal or templated one is a tooltip and counts.
 * - `icon-only-label` (`sim-ui-copy.md` "Tooltip"): a `Button size='icon' | 'icon-sm'` or a
 *   `Chip`/`ChipLink` with `iconOnly` and no `aria-label`/`aria-labelledby`. An element with a
 *   spread may receive its label through it and is not counted.
 * - `tooltip-repeats-label` (`sim-ui-copy.md` "Tooltip"): a `Tooltip.Root` whose `Tooltip.Trigger`
 *   wraps a `Button`, `Chip` or `ChipLink` with a literal `aria-label`, and whose `Tooltip.Content`
 *   is only that same literal text. The emcn control already shows its `aria-label` as its tooltip;
 *   a content that adds anything (a shortcut, another element, other words) is not counted.
 * - `checkbox-row` (`sim-styling.md` "The sanctioned forms"): a `<label>` that wraps a `Checkbox`, or a
 *   `Checkbox` whose `id` is the `htmlFor` of a `Label`/`label` in the same file (the same literal,
 *   identifier or template text). The labelled checkbox row is emcn's `CheckboxRow`, which owns the
 *   hit area, hover tint and spacing.
 * - `row-arrow` (`sim-styling.md` "Never"): an `ActivityRow` whose `textMetadata` or `actions` is a
 *   JSX `ArrowRight`, `ArrowUpRight` or `ChevronRight`, or a name bound to one in the same file. A
 *   selectable row shows it can be chosen by its hover and focus, never a trailing arrow.
 * - `modal-open-props` (`emcn-components.md` "Component catalogue"): in a `.tsx` file that renders a
 *   `ChipModal` or `ChipConfirmModal`, a props interface or type with an `isOpen` field. A
 *   controlled modal takes `open` and `onOpenChange`, as `ChipModal` does.
 * - `menu-width` (`sim-styling.md` "Never"): a `DropdownMenuContent` whose `className` sets
 *   `w-[…]` or `min-w-[…]`. A wide menu is `width='menu'`; the default fits its rows.
 * - `native-control` (`sim-styling.md` "The sanctioned forms"): a JSX `<select>`, or an `<input>`
 *   whose literal `type` is one emcn draws (`checkbox`, `radio`, `date`, `time`, `range`, `color`, …).
 *   emcn's own source implements them and is not in scope.
 * - `chip-chrome` (`emcn-components.md` "Component catalogue"): a `Chip`/`ChipLink` or the
 *   `RowActionsTrigger` built on it (by its imported name) whose `className` sets a font weight or
 *   an outer margin; `m*-auto` aligns it in its row and is not counted. A pull onto a content edge
 *   is `edge`.
 * - `alert-owner` (`sim-styling.md` "The sanctioned forms"): a JSX element with a literal
 *   `role='alert'`. The parts that announce a failure own the role: `ChipModalError` in a dialog,
 *   `FieldError` (or a field's `error`) beside a field, `ResourceLoadError` for a failed read. Not
 *   read: auth pages (files importing `@sim/auth-ui`) and `components/resource-states/`, which
 *   implements the load-failure part.
 * - `hand-rolled-progress` (`sim-styling.md` "The sanctioned forms"): a JSX element with a literal
 *   `role='progressbar'` or `role='meter'`. A bar or meter is the shared `Progress`
 *   (`components/ui/progress.tsx`, `size` and `tone`), so every one has the same track, fill and
 *   motion. The browser pane's indeterminate loading bar ({@link PROGRESS_OWNERS}) is not a bar of
 *   a value and keeps its own. A shared `Progress` that passes `indicatorClassName`, or an `h-*` or
 *   `bg-*` class in its `className`, is restyled by hand too: `size` and `tone` are the way.
 * - `loading-state` (`sim-styling.md` "The sanctioned forms"; no skeletons): an `animate-pulse`
 *   class, a JSX element whose name ends in `Skeleton`, or a DOM element whose own text opens
 *   `Loading` and is not `sr-only`. Loading is `LoadingStatus` or a `Spinner`.
 * - `hover-open` (`sim-styling.md` "States"): an inline `onMouseEnter`/`onPointerEnter` (or `…Over`)
 *   handler that calls `set…Open(true)`, `setOpen(true)` or `onOpenChange(true)`. Menus and
 *   popovers open on click; a handler declared elsewhere is left to review.
 * - `action-icon` (`sim-ui-copy.md` "Action verbs", the `row-actions` builders): a command whose
 *   visible label and icon are both literal and whose verb has one mark ({@link VERB_ICONS}): a
 *   menu action object (`label` + `icon` beside `onSelect`, `href` or `children`) or an element
 *   whose own text is the label and whose `icon`/`leftIcon` prop or one emcn icon child is the mark.
 *   A place's name ({@link NAME_ICONS}: `Files`, `Tables`, …) is held to its sidebar mark on any
 *   object pairing the label with an icon, command or not. Icon-only controls are not read. An
 *   emcn `Chip`, `ChipLink` or `Button` labelled `Try again`/`Retry` with no icon prop, icon child
 *   or spread is flagged too, as is a toast `action`/`secondaryAction` object so labelled with no
 *   `icon`: a retry control leads with `RefreshCw`.
 * - `labelled-button` (`sim-styling.md` "The sanctioned forms"): an emcn `Button` outside the
 *   workflow canvas and its preview that is not the icon-only toolbar button (`size='icon'`,
 *   `'icon-sm'` or `iconPadding`). A labelled action is a `Chip`. A `p-0` button (inline text, or an
 *   icon control sized by hand) and one with a spread or a computed `size` are not counted.
 * - `icon-button-resize` (`emcn-components.md` "Component catalogue"; ratcheted): an emcn
 *   `Button` (by its imported name) with a literal `size='icon' | 'icon-sm'` whose `className` sets
 *   a size, width or height (`size-5`, `h-6`, `min-w-[20px]`). The two icon sizes are the 28px and 24px controls, so
 *   every icon button in a row lines up; a tighter row sizes its container, never the button. A
 *   phone or touch enlargement of the hit target (`max-sm:`, `max-md:`, `pointer-coarse:`) and a
 *   pseudo-element's box (`before:`, `after:`) do not resize the control and are not counted.
 * - `button-edge` (`emcn-components.md` "Component catalogue", `sim-styling.md` "Optical
 *   alignment"): a control that takes `edge`, by its imported name (an emcn `Button`,
 *   `ChipDropdown`, `ChipDatePicker` or `RowActionsMenu`; the app's `DateRangeFilter` or
 *   `SidebarRowAction`), whose `className` sets a negative inline margin (`-ml-1`, `-mr-1.5`,
 *   `md:-mx-2`, `-ms-1`). `RowActionsTrigger` is read by `chip-chrome`.
 *   That margin is the optical pull onto a content edge, which `edge='start' | 'end'` owns: it
 *   moves each size by its own inset, so the glyph lands on the line.
 * - `destructive-item` (`emcn-components.md` "DropdownMenu"): a `DropdownMenuItem` whose text
 *   opens `Delete`/`Remove` (not `Remove from`, which keeps the item) without
 *   `variant='destructive'`, or a spread-free menu action object (`label` beside `onSelect`)
 *   reading so without `destructive` or `variant`.
 * - `offline-pause` (`sim-styling.md` "Read-only"): any `editPausedReason` in `apps/sim` outside
 *   the workflow editor (`w/[workflowId]/`, less its deploy modal, whose tabs all save over HTTP)
 *   and the permissions provider that sets it. Only a write
 *   sent over the realtime workflow connection pauses while that connection is down; everything
 *   else saves over HTTP, so it gates on the role flags and never pauses. Tests are read too, so a
 *   fixture can't keep the old behaviour alive. Outside the same allowlist, and outside tests, it
 *   also flags reading the connection-aware `canEdit`/`canAdmin` from `useUserPermissionsContext()`:
 *   `useUserPermissionsContext().canEdit`, `const { canEdit } = useUserPermissionsContext()`, or
 *   `userPermissions.canEdit` (and any name bound to the hook's result, or to `userPermissions`
 *   destructured under another name from `useWorkspacePermissionsContext()`). A renaming destructure of
 *   a role flag (`{ hasAdminRole: canAdmin }`) is the role, not the connection, and is fine.
 * - `main-landmark` (`sim-components.md` "Landmarks"): a `<main>` element, or an element with
 *   `role='main'`, in a module under the workspace or organization routes
 *   (`app/workspace/[workspaceId]/`, `app/o/[organizationId]/`) other than `WorkspaceChrome`,
 *   whose content pane is every such page's one `main`, the access-denied shells that render in
 *   its place, and `StandaloneConversationMain`, the page of the extension's standalone quick chat,
 *   which renders outside the chrome. A second or nested `main` makes the landmark ambiguous for the people who jump to
 *   it. Pages outside those routes (public pages, the extension, the standalone settings shell)
 *   are their own shells and are not read.
 */
import {
  attributeExpression,
  attributeNamed,
  boundName,
  type Check,
  classNameText,
  classTokens,
  hasSpreadAttribute,
  type ImportBinding,
  importBindings,
  isCallExpression,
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
  utilityOf,
  variantPrefixOf,
  type Violation as SourceViolation,
  walk,
} from './core'

const FIXES = {
  'inline-props':
    'Declare the props as a named interface beside the component or hook (`interface RowProps { … }`, then `function Row({ id }: RowProps)`) (.claude/rules/sim-components.md, sim-hooks.md).',
  'subview-key-literal':
    "Declare the URL key once in the feature's `search-params.ts` (`export const toolIdParam = { key: 'custom-tool-id' }`) and pass `idParam: toolIdParam.key`; an existing key keeps its spelling so old links still open (.claude/rules/sim-settings-pages.md \"Detail sub-views\").",
  'legacy-field':
    'Use the chip field: `ChipInput` for `Input`, `ChipTextarea` for `Textarea`, `ChipDropdown`/`ChipCombobox` for `Combobox`. The legacy fields are for the workflow canvas only (.claude/rules/emcn-components.md).',
  'auth-ui-alias':
    'Import the `@sim/auth-ui` part under its own name (`AuthButton`, `AuthLinkButton`, …). Aliasing it to an emcn name makes the page read as emcn, so its props and the design-system checks are read against the wrong component (.claude/rules/sim-styling.md "Auth pages").',
  'native-title':
    'Drop the native `title=` tooltip: a clipped label is `OverflowText`, an icon-only control names itself with `aria-label`, anything else is the emcn `Tooltip` (.claude/rules/sim-styling.md "Never").',
  'icon-only-label':
    'Give the icon-only control an `aria-label`: it is the accessible name and the tooltip the control shows (.claude/rules/sim-ui-copy.md "Tooltip").',
  'tooltip-repeats-label':
    'Drop the `Tooltip` wrapper: the control already shows its `aria-label` as its tooltip. Keep a `Tooltip` only when it says more than the label (.claude/rules/sim-ui-copy.md "Tooltip").',
  'checkbox-row':
    'Render the labelled checkbox as emcn `CheckboxRow` (`id`, the label as children, `trailing`), which owns the hit area, hover tint and spacing (.claude/rules/sim-styling.md "The sanctioned forms").',
  'row-arrow':
    'Drop the trailing arrow from the `ActivityRow`: its hover and focus already show it can be chosen (.claude/rules/sim-styling.md "Never").',
  'modal-open-props':
    'Name the modal\'s props `open` and `onOpenChange: (open: boolean) => void`, as `ChipModal` does; a caller passes its setter or `(open) => !open && close()` (.claude/rules/emcn-components.md "Component catalogue").',
  'menu-width':
    'Size the menu with `width=\'menu\'` (or leave the default, which fits its rows); never an arbitrary `w-[…]`/`min-w-[…]` on `DropdownMenuContent` (.claude/rules/sim-styling.md "Never").',
  'native-control':
    'Use the emcn control: `Checkbox`/`CheckboxRow` for a checkbox, `ChipSwitch` for a choice of a few values, `ChipDropdown` for a select, `ChipDatePicker`/`ChipTimePicker` for a date or time, `Slider` for a range (.claude/rules/sim-styling.md "The sanctioned forms").',
  'chip-chrome':
    "A chip owns its type and spacing: drop the font weight, and space chips with the parent's `gap` (or `edge='start' | 'end'` to line a bare chip's first or last mark up with the content edge), never a margin on the chip (.claude/rules/emcn-components.md \"Component catalogue\").",
  'alert-owner':
    "Announce the failure through the part that owns `role='alert'`: `ChipModalError` in a dialog (or return the rejected promise from `confirm.onClick` / `primaryAction.onClick`), emcn `FieldError` or the field's `error` beside a field, `ResourceLoadError` (`inline` to paint it in place) for a failed read, a toast for a failed action. A note that is not a failure takes `role='status'` (.claude/rules/sim-styling.md \"The sanctioned forms\").",
  'hand-rolled-progress':
    "Use the shared `Progress` (`@/components/ui/progress`): `value` of `max`, `size='sm'` for a 4px bar beside a figure or in a row, `tone='error'` for a meter past its limit, `aria-label` naming what it measures; never `indicatorClassName` or an `h-*`/`bg-*` class (.claude/rules/sim-styling.md \"The sanctioned forms\").",
  'loading-state':
    'Show loading as `LoadingStatus` (`@/components/ui`), a `Spinner`, or the shared `ResourceChromeFallback`, never a skeleton or `animate-pulse` placeholder; an unworded busy region keeps its text in `sr-only` (.claude/rules/sim-styling.md "The sanctioned forms").',
  'hover-open':
    'Open menus, popovers and panels on click (`DropdownMenu`, `Popover`); hover only shows a `Tooltip`. The chat source preview is the one hover card (.claude/rules/sim-styling.md "States").',
  'action-icon':
    'Use the mark the detail line names: one per verb or place (`VERB_ICONS`/`NAME_ICONS` in scripts/source-conventions/components.ts; .claude/rules/sim-styling.md "One mark per verb"), or build the row with the `…/components/row-actions` builder.',
  'labelled-button':
    "A labelled action is a `Chip` (`size='sm'` for the 24px control, `leftIcon` for its mark, `edge='start'` to line a bare one up with the content edge); emcn `Button` outside the workflow canvas is the icon-only toolbar button (`size='icon'`, `'icon-sm'` or `iconPadding`, with `aria-label`) (.claude/rules/sim-styling.md \"The sanctioned forms\").",
  'offline-pause':
    'This control saves over HTTP, so it must not pause while the realtime workflow connection is down: gate it on the role alone (`hasEditRole`/`hasAdminRole` from `useUserPermissionsContext()`; `canEdit`/`canAdmin` there also turn false offline) and drop `editPausedReason`. Only edits sent through the workflow connection, inside `w/[workflowId]/`, pause (.claude/rules/sim-styling.md "Read-only").',
  'icon-button-resize':
    "Drop the size, width or height class: an icon button is `size='icon'` (28px) or `size='icon-sm'` (24px), so every one lines up. If it doesn't fit, change its container (a fixed-height row with the button centred in it), never the button (.claude/rules/emcn-components.md \"Component catalogue\").",
  'button-edge':
    "Drop the negative margin and pass `edge='start'` (a control leading its row) or `edge='end'` (one ending it): the control moves by its own inset, so its glyph or label sits on the content edge and its hover fill reaches past it (.claude/rules/sim-styling.md \"Optical alignment\").",
  'main-landmark':
    'Render this as a `div`: `WorkspaceChrome`\'s content pane is the page\'s one `main` landmark, and the access-denied shells that replace the chrome own theirs (.claude/rules/sim-components.md "Landmarks").',
  'destructive-item':
    'Mark the Delete/Remove row destructive: `variant=\'destructive\'` on a `DropdownMenuItem`, `destructive: true` on a menu action (or build it with `deleteAction(fn, { label })` from `…/components/row-actions`), never a hand-coloured className (.claude/rules/emcn-components.md "DropdownMenu").',
}

type ComponentsRule = keyof typeof FIXES
type Violation = SourceViolation<ComponentsRule>

const COMPONENT_NAME = /^[A-Z][A-Za-z0-9]*$/

const HOOK_NAME = /^use[A-Z0-9]/

/** Each wrapper's position of the props among its type arguments: `memo<P>`, `forwardRef<R, P>`. */
const COMPONENT_WRAPPERS = new Map([
  ['memo', 0],
  ['forwardRef', 1],
])

const COMPONENT_TYPES = new Set(['FC', 'FunctionComponent'])

/** `const Row: FC<{ id: string }> = …`: the props are the component type's first argument. */
function hasInlineComponentType(id: Node): boolean {
  const type = (id.typeAnnotation as Node | undefined)?.typeAnnotation as Node | undefined
  if (type?.type !== 'TSTypeReference') return false
  const typeName = type.typeName as Node
  const name = typeName.type === 'TSQualifiedName' ? (typeName.right as Node).name : typeName.name
  const first = ((type.typeParameters as Node | undefined)?.params as Node[] | undefined)?.[0]
  return COMPONENT_TYPES.has(name as string) && first?.type === 'TSTypeLiteral'
}

/**
 * The component inside any nesting of `memo(…)` and `forwardRef(…)`, and whether a wrapper was
 * given its props inline as a type argument (`forwardRef<HTMLDivElement, { id: string }>(…)`).
 */
function wrappedComponent(init: Node | undefined): { fn: Node | undefined; inlineType: boolean } {
  let current = init
  let inlineType = false
  while (current && isCallExpression(current)) {
    const callee = unwrap(current.callee as Node)
    const name = callee && boundName(callee)
    const propsIndex = name === undefined ? undefined : COMPONENT_WRAPPERS.get(name)
    if (propsIndex === undefined) break
    const typeArguments = (current.typeParameters as Node | undefined)?.params as Node[] | undefined
    if (typeArguments?.[propsIndex]?.type === 'TSTypeLiteral') inlineType = true
    current = unwrap((current.arguments as Node[])[0])
  }
  return { fn: current, inlineType }
}

/** A component or hook whose first parameter is typed with an inline object type literal. */
function findInlineProps(file: string, program: Node): Violation[] {
  const component = file.endsWith('.tsx')
  const violations: Violation[] = []
  const seen = new Set<Node>()
  const check = (name: string | undefined, fn: Node | undefined) => {
    if (!name || !fn || seen.has(fn)) return
    if (!(HOOK_NAME.test(name) || (component && COMPONENT_NAME.test(name)))) return
    if (
      !['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(fn.type)
    ) {
      return
    }
    const param = (fn.params as Node[])[0]
    const first = param?.type === 'AssignmentPattern' ? (param.left as Node) : param
    const annotation = (first?.typeAnnotation as Node | undefined)?.typeAnnotation as
      Node | undefined
    seen.add(fn)
    if (annotation?.type === 'TSTypeLiteral') {
      violations.push({ rule: 'inline-props', file, line: lineOf(first), detail: name })
    }
  }
  /** A declared component's props can be inline in its type or a wrapper's type argument too. */
  const checkDeclared = (
    name: string,
    at: Node,
    wrapped: { fn: Node | undefined; inlineType: boolean },
    inlineComponentType: boolean
  ) => {
    if (!(component && (wrapped.inlineType || inlineComponentType))) {
      check(name, wrapped.fn)
      return
    }
    violations.push({ rule: 'inline-props', file, line: lineOf(at), detail: name })
    if (wrapped.fn) seen.add(wrapped.fn)
  }
  walk(program, (node) => {
    if (node.type === 'ExportDefaultDeclaration' && component) {
      // An anonymous default export is still the file's component.
      const declaration = node.declaration as Node
      const name = ((declaration.id as Node | null | undefined)?.name as string) ?? 'Default'
      checkDeclared(name, declaration, wrappedComponent(unwrap(declaration)), false)
    } else if (node.type === 'VariableDeclarator' && (node.id as Node).type === 'Identifier') {
      const id = node.id as Node
      checkDeclared(
        id.name as string,
        id,
        wrappedComponent(unwrap(node.init as Node)),
        component && hasInlineComponentType(id)
      )
    } else if (
      (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') &&
      node.id
    ) {
      check((node.id as Node).name as string, node)
    }
  })
  return violations
}

/** DOM elements whose `title` attribute is their accessible name or their content, not a tooltip. */
const TITLED_ELEMENTS = new Set(['iframe', 'abbr', 'link', 'style', 'meta'])

/**
 * DOM elements that render a document's own title: a markdown image keeps `![alt](src "title")`.
 * There a title passed through from the content is the content; one the code writes is a tooltip.
 */
const CONTENT_TITLED_ELEMENTS = new Set(['img'])

/** Components that pass `title` straight to their DOM element, where it is a native tooltip. */
const TITLE_FORWARDING_COMPONENTS = new Set(['Chip', 'ChipLink', 'Button', 'Link'])

/** Every literal a JSX attribute can take: its text, or each literal branch of a conditional. */
function jsxAttributeTexts(attribute: Node): string[] {
  const text = jsxAttributeText(attribute)
  if (text !== undefined) return [text]
  const value = attribute.value as Node | null
  return value?.type === 'JSXExpressionContainer' ? titleStarts(value.expression as Node) : []
}

function findNativeTitles(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXOpeningElement') return
    const name = node.name as Node
    if (name.type !== 'JSXIdentifier') return
    const element = name.name as string
    if (!/^[a-z]/.test(element) && !TITLE_FORWARDING_COMPONENTS.has(element)) return
    if (TITLED_ELEMENTS.has(element)) return
    for (const attribute of node.attributes as Node[]) {
      if (jsxAttributeName(attribute) !== 'title') continue
      if (CONTENT_TITLED_ELEMENTS.has(element) && !jsxAttributeTexts(attribute).length) continue
      violations.push({
        rule: 'native-title',
        file,
        line: lineOf(attribute),
        detail: `<${name.name}>`,
      })
    }
  })
  return violations
}

/** The sizes that make emcn's `Button` the icon-only toolbar button. */
const ICON_BUTTON_SIZES = new Set(['icon', 'icon-sm'])

function findUnlabelledIconControls(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXOpeningElement') return
    const name = node.name as Node
    if (name.type !== 'JSXIdentifier') return
    const attributes = node.attributes as Node[]
    if (attributes.some((attribute) => attribute.type === 'JSXSpreadAttribute')) return
    const byName = new Map(attributes.map((attribute) => [jsxAttributeName(attribute), attribute]))
    if (byName.has('aria-label') || byName.has('aria-labelledby')) return
    const size = byName.get('size')
    const iconSized =
      name.name === 'Button' &&
      size !== undefined &&
      jsxAttributeTexts(size).some((text) => ICON_BUTTON_SIZES.has(text))
    const iconOnly = byName.get('iconOnly')
    const iconOnlyChip =
      (name.name === 'Chip' || name.name === 'ChipLink') &&
      iconOnly !== undefined &&
      !(
        (iconOnly.value as Node | null)?.type === 'JSXExpressionContainer' &&
        ((iconOnly.value as Node).expression as Node).type === 'BooleanLiteral' &&
        (((iconOnly.value as Node).expression as Node).value as boolean) === false
      )
    if (iconSized || iconOnlyChip) {
      violations.push({
        rule: 'icon-only-label',
        file,
        line: lineOf(node),
        detail: `<${name.name}>`,
      })
    }
  })
  return violations
}

/** The emcn controls that show their own `aria-label` as a tooltip. */
const SELF_TOOLTIP_CONTROLS = new Set(['Button', 'Chip', 'ChipLink'])

/** An element's text when its children are only text and string literals; undefined otherwise. */
function literalChildrenText(element: Node): string | undefined {
  const parts: string[] = []
  for (const child of element.children as Node[]) {
    if (child.type === 'JSXText') parts.push(child.value as string)
    else if (child.type !== 'JSXExpressionContainer') return undefined
    else {
      const text = stringValue(child.expression)
      if (text === undefined) return undefined
      parts.push(text)
    }
  }
  return parts.join('').trim()
}

function findRepeatedTooltipLabels(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement' || jsxElementName(node) !== 'Tooltip.Root') return
    const parts = (node.children as Node[]).filter((child) => child.type === 'JSXElement')
    const trigger = parts.find((part) => jsxElementName(part) === 'Tooltip.Trigger')
    const content = parts.find((part) => jsxElementName(part) === 'Tooltip.Content')
    const control = (trigger?.children as Node[] | undefined)?.find(
      (child) => child.type === 'JSXElement'
    )
    if (!content || !control || !SELF_TOOLTIP_CONTROLS.has(jsxElementName(control) ?? '')) return
    const labelAttribute = attributeNamed(control, 'aria-label')
    const label = labelAttribute && jsxAttributeText(labelAttribute)
    if (label && literalChildrenText(content) === label) {
      violations.push({ rule: 'tooltip-repeats-label', file, line: lineOf(node), detail: label })
    }
  })
  return violations
}

/** Whether a JSX subtree renders an element whose tag `matches`, the root itself excluded. */
function containsElement(root: Node, matches: (name: string) => boolean): boolean {
  let found = false
  walk(root.children, (node) => {
    if (found || node.type !== 'JSXElement') return
    const name = jsxElementName(node)
    if (name && matches(name)) found = true
  })
  return found
}

const MENU_WIDTH = /^(?:min-)?w-\[/

/** An `id`/`htmlFor` value as comparable text: a literal's value, else the expression's source. */
function idKey(attribute: Node | undefined, source: string): string | undefined {
  if (!attribute) return undefined
  const literal = jsxAttributeText(attribute)
  if (literal !== undefined) return `'${literal}'`
  const expression = attributeExpression(attribute)
  if (!expression) return undefined
  return source.slice(expression.start as number, expression.end as number)
}

/** `checkbox-row` and `menu-width`: hand-built versions of an emcn part. */
function findHandBuiltParts(file: string, program: Node, source: string): Violation[] {
  const violations: Violation[] = []
  const labelled = new Set<string>()
  const checkboxes: Array<{ key: string; node: Node }> = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const name = jsxElementName(node)
    if (name === 'Label' || name === 'label') {
      if (containsElement(node, (child) => child === 'Checkbox')) return
      const key = idKey(attributeNamed(node, 'htmlFor'), source)
      if (key) labelled.add(key)
    } else if (name === 'Checkbox') {
      const key = idKey(attributeNamed(node, 'id'), source)
      if (key) checkboxes.push({ key, node })
    }
  })
  for (const { key, node } of checkboxes) {
    if (labelled.has(key)) {
      violations.push({
        rule: 'checkbox-row',
        file,
        line: lineOf(node),
        detail: `Checkbox id={${key}} + Label htmlFor`,
      })
    }
  }
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const name = jsxElementName(node)
    if (name === 'label' && containsElement(node, (child) => child === 'Checkbox')) {
      violations.push({ rule: 'checkbox-row', file, line: lineOf(node), detail: '<label>' })
    } else if (name === 'DropdownMenuContent') {
      const className = attributeNamed(node, 'className')
      if (!className) return
      for (const { text, line } of stringChunks(className)) {
        for (const { token, line: tokenLine } of classTokens(text, line)) {
          if (MENU_WIDTH.test(utilityOf(token))) {
            violations.push({ rule: 'menu-width', file, line: tokenLine, detail: token })
          }
        }
      }
    }
  })
  return violations
}

/** A skeleton (`animate-pulse`, a `…Skeleton` element) or a bare `Loading…` line in a DOM element. */
function findLoadingStates(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const { text, line } of stringChunks(program)) {
    for (const { token, line: tokenLine } of classTokens(text, line)) {
      if (utilityOf(token) === 'animate-pulse') {
        violations.push({ rule: 'loading-state', file, line: tokenLine, detail: token })
      }
    }
  }
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const name = jsxElementName(node)
    if (!name) return
    if (/Skeleton$/.test(name)) {
      violations.push({ rule: 'loading-state', file, line: lineOf(node), detail: `<${name}>` })
    } else if (
      /^[a-z]/.test(name) &&
      /^Loading\b/.test(ownText(node)) &&
      !/(?:^|\s)sr-only(?:\s|$)/.test(classNameText(node))
    ) {
      violations.push({
        rule: 'loading-state',
        file,
        line: lineOf(node),
        detail: `<${name}>${ownText(node)}`,
      })
    }
  })
  return violations.sort((a, b) => a.line - b.line)
}

/** A hand-built `role='alert'`: the failure parts own the role. */
function findHandAlerts(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const role = attributeNamed(node, 'role')
    if (!role || jsxAttributeText(role) !== 'alert') return
    violations.push({
      rule: 'alert-owner',
      file,
      line: lineOf(node),
      detail: `<${jsxElementName(node) ?? '?'}>`,
    })
  })
  return violations
}

/** The shared bar, and the browser pane's indeterminate loading bar, which shows no value. */
const PROGRESS_OWNERS = [
  'apps/sim/components/ui/progress.tsx',
  'apps/sim/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-loading-bar.tsx',
]

const PROGRESS_ROLES = new Set(['progressbar', 'meter'])

/** Where the shared `Progress` is imported from. */
const PROGRESS_SOURCE = /^@\/components\/ui(?:\/progress)?$/

/** A height or fill on the shared `Progress`'s `className`: its `size` and `tone` set those. */
const PROGRESS_RESTYLE = /^(?:h|bg)-/

/**
 * A hand-built `role='progressbar'` or `role='meter'`: the shared `Progress` owns the role. And a
 * shared `Progress` restyled past its `size` and `tone`: an `indicatorClassName`, or an `h-*` or
 * `bg-*` class.
 */
function findHandProgress(file: string, program: Node): Violation[] {
  const imports = importBindings(program)
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const name = jsxElementName(node)
    const binding = name ? imports.get(name) : undefined
    if (binding?.imported === 'Progress' && PROGRESS_SOURCE.test(binding.source)) {
      if (attributeNamed(node, 'indicatorClassName')) {
        violations.push({
          rule: 'hand-rolled-progress',
          file,
          line: lineOf(node),
          detail: `<${name}> indicatorClassName`,
        })
      }
      const className = attributeNamed(node, 'className')
      for (const { text, line } of className ? stringChunks(className) : []) {
        for (const { token, line: tokenLine } of classTokens(text, line)) {
          if (!PROGRESS_RESTYLE.test(utilityOf(token))) continue
          violations.push({
            rule: 'hand-rolled-progress',
            file,
            line: tokenLine,
            detail: `<${name}> ${token}`,
          })
        }
      }
      return
    }
    const role = attributeNamed(node, 'role')
    if (!role || !PROGRESS_ROLES.has(jsxAttributeText(role) ?? '')) return
    violations.push({
      rule: 'hand-rolled-progress',
      file,
      line: lineOf(node),
      detail: `<${jsxElementName(node) ?? '?'} role='${jsxAttributeText(role)}'>`,
    })
  })
  return violations
}

const CHIP_COMPONENTS = new Set(['Chip', 'ChipLink', 'RowActionsTrigger'])

const CHIP_WEIGHT = /^font-(?:medium|semibold|bold)$/

/** An outer margin; `auto` margins align a chip in its row and are layout, not spacing. */
const CHIP_MARGIN = /^-?m[trblxyse]?-(?!auto$)/

/** A `Chip`/`ChipLink`/`RowActionsTrigger` whose `className` sets a font weight or an outer margin. */
function findChipChrome(file: string, program: Node): Violation[] {
  const imports = importBindings(program)
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const name = jsxElementName(node)
    const binding = name ? imports.get(name) : undefined
    if (binding?.source !== '@sim/emcn' || !CHIP_COMPONENTS.has(binding.imported)) return
    const attribute = attributeNamed(node, 'className')
    if (!attribute) return
    for (const { text, line } of stringChunks(attribute)) {
      for (const { token, line: tokenLine } of classTokens(text, line)) {
        const utility = utilityOf(token)
        if (CHIP_WEIGHT.test(utility) || CHIP_MARGIN.test(utility)) {
          violations.push({
            rule: 'chip-chrome',
            file,
            line: tokenLine,
            detail: `<${name}> ${token}`,
          })
        }
      }
    }
  })
  return violations
}

/** Native input types emcn draws itself: `Checkbox`, `ChipDatePicker`, `ChipTimePicker`, `Slider`, … */
const NATIVE_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'date',
  'time',
  'datetime-local',
  'month',
  'week',
  'range',
  'color',
])

/** A native `<select>`, or an `<input>` whose literal `type` emcn has a control for. */
function findNativeControls(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXOpeningElement') return
    const name = node.name as Node
    if (name.type !== 'JSXIdentifier') return
    if (name.name === 'select') {
      violations.push({ rule: 'native-control', file, line: lineOf(node), detail: '<select>' })
      return
    }
    if (name.name !== 'input') return
    const type = (node.attributes as Node[]).find(
      (attribute) => jsxAttributeName(attribute) === 'type'
    )
    const value = type ? jsxAttributeText(type) : undefined
    if (value && NATIVE_INPUT_TYPES.has(value)) {
      violations.push({
        rule: 'native-control',
        file,
        line: lineOf(node),
        detail: `<input type='${value}'>`,
      })
    }
  })
  return violations
}

const HOVER_HANDLERS = new Set(['onMouseEnter', 'onMouseOver', 'onPointerEnter', 'onPointerOver'])

const OPEN_SETTER = /^(?:set[A-Z]\w*Open|setOpen|onOpenChange)$/

/** A hover handler written inline that opens something: `onMouseEnter={() => setMenuOpen(true)}`. */
function findHoverOpens(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXAttribute' || !HOVER_HANDLERS.has(jsxAttributeName(node) ?? '')) return
    let opens = false
    walk(node.value, (part) => {
      if (opens || !isCallExpression(part)) return
      const callee = unwrap(part.callee as Node)
      const name = callee ? boundName(callee) : undefined
      const first = unwrap((part.arguments as Node[])[0])
      opens =
        name !== undefined &&
        OPEN_SETTER.test(name) &&
        first?.type === 'BooleanLiteral' &&
        first.value === true
    })
    if (opens) {
      violations.push({
        rule: 'hover-open',
        file,
        line: lineOf(node),
        detail: jsxAttributeName(node) ?? '',
      })
    }
  })
  return violations
}

/**
 * The one mark per verb (`sim-ui-copy.md` "Action verbs", the `row-actions` builders), keyed by
 * the label it opens. Checked first to last; the first pattern that matches a label decides.
 */
const VERB_ICONS: Array<{ label: RegExp; icons: readonly string[] }> = [
  // `Remove from …` takes an item out of a container and keeps it: Leave's mark, not Delete's.
  { label: /^Remove from\b/, icons: ['LogOut'] },
  { label: /^(?:Delete|Remove|Revoke)\b/, icons: ['Trash'] },
  { label: /^(?:Rename|Edit)\b/, icons: ['Pencil'] },
  { label: /^Copy\b.*\blink$/, icons: ['Link'] },
  { label: /^(?:Copy|Duplicate)\b/, icons: ['Duplicate'] },
  { label: /^Share$/, icons: ['UserPlus'] },
  { label: /^Open in new tab$/, icons: ['ArrowUpRight'] },
  { label: /^(?:Download|Export)\b/, icons: ['Download'] },
  { label: /^Pin$/, icons: ['Pin'] },
  { label: /^Unpin$/, icons: ['PinOff'] },
  { label: /^Move to\b/, icons: ['FolderInput'] },
  { label: /^New folder$/, icons: ['FolderPlus'] },
  { label: /^(?:Retry|Try again|Reconnect|Sync)\b/, icons: ['RefreshCw'] },
  { label: /^(?:Restore|Undo)\b/, icons: ['Undo'] },
  { label: /^(?:Resend|Re-invite)\b/, icons: ['Send'] },
  { label: /^(?:Run(?: now| workflow| from block)?|Resume\b.*)$/, icons: ['PlayOutline'] },
  { label: /^Stop\b/, icons: ['Square'] },
  { label: /^(?:Leave|Sign out)\b/, icons: ['LogOut'] },
  { label: /^View\b/, icons: ['Eye'] },
  { label: /^(?:Invite|Add members?)\b/, icons: ['UserPlus'] },
  { label: /^Disconnect\b/, icons: ['Unlink'] },
  { label: /^Security$/, icons: ['Lock'] },
  { label: /^(?:Upload|Import)\b/, icons: ['Upload', 'ImageUp'] },
  { label: /^Zoom in$/, icons: ['ZoomIn'] },
  { label: /^Zoom out$/, icons: ['ZoomOut'] },
  { label: /^Actual size$/, icons: ['ZoomReset'] },
  { label: /^Fit\b/, icons: ['SelectAll'] },
]

/**
 * The one mark per place or resource, keyed by its whole label, so a destination reads the same
 * in the sidebar, the chat's resource tabs and ⌘K. Read on any object or element that pairs the
 * label with a literal icon, command or not.
 */
const NAME_ICONS: ReadonlyMap<string, string> = new Map([
  ['Workflows', 'Workflow'],
  ['Tables', 'Table'],
  ['Files', 'Files'],
  ['Knowledge bases', 'Database'],
  ['Integrations', 'Integration'],
  ['Tests', 'ShieldCheck'],
  ['Logs', 'Library'],
  ['Dashboards', 'Dashboard'],
])

/** The mark a label must carry: its name's, else its verb's; undefined when neither is mapped. */
function expectedIcons(label: string): readonly string[] | undefined {
  const name = NAME_ICONS.get(label)
  if (name) return [name]
  return VERB_ICONS.find((entry) => entry.label.test(label))?.icons
}

/** A retry command's label: `Try again` or `Retry`. */
const RETRY_LABEL = /^(?:Try again|Retry)$/

/** The props an emcn control takes its leading mark through. */
const ICON_PROPS = ['icon', 'leftIcon', 'leadingIcon'] as const

/** emcn's labelled controls, by imported name. */
const EMCN_CONTROLS = new Set(['Chip', 'ChipLink', 'Button'])

/**
 * The retry label an element shows: its own text, or a literal branch of its one expression child
 * (`{isFetching ? 'Retrying…' : 'Try again'}`).
 */
function retryLabel(element: Node): string | undefined {
  const own = ownText(element)
  if (RETRY_LABEL.test(own)) return own
  for (const child of element.children as Node[]) {
    if (child.type !== 'JSXExpressionContainer') continue
    const label = titleStarts(child.expression as Node).find((text) => RETRY_LABEL.test(text))
    if (label) return label
  }
  return undefined
}

/**
 * An emcn `Chip`, `ChipLink` or `Button` labelled `Try again`/`Retry` with no `leftIcon`/`icon`,
 * no icon child and no spread (which may carry the icon): the retry chip leads with `RefreshCw`.
 */
function isUnmarkedRetry(element: Node, imports: Map<string, ImportBinding>): boolean {
  const binding = imports.get(jsxElementName(element) ?? '')
  if (binding?.source !== '@sim/emcn' || !EMCN_CONTROLS.has(binding.imported)) return false
  if (!retryLabel(element)) return false
  if (hasSpreadAttribute(element)) return false
  if (ICON_PROPS.some((prop) => attributeNamed(element, prop))) return false
  return !(element.children as Node[]).some((child) => child.type === 'JSXElement')
}

/** The toast option keys that take a `{ label, onClick, icon }` action. */
const TOAST_ACTION_KEYS = new Set(['action', 'secondaryAction'])

/**
 * A toast action object (`action: { label: 'Try again', onClick }`) with a retry label and no
 * `icon` or spread: the toast's retry chip leads with `RefreshCw` like every other.
 */
function unmarkedToastRetry(action: Node): string | undefined {
  let label: string | undefined
  for (const property of action.properties as Node[]) {
    if (property.type !== 'ObjectProperty') return undefined
    const key = propertyKeyName(property)
    if (key === 'icon') return undefined
    if (key === 'label') label = stringValue(unwrap(property.value as Node))
  }
  return label !== undefined && RETRY_LABEL.test(label) ? label : undefined
}

/**
 * A command whose visible label and icon are both written out where the label's verb has one
 * mark: a menu action object (`label` and `icon` beside `onSelect`, `href` or `children`), or an
 * element whose own text is the label and whose `icon`/`leftIcon` prop or single emcn icon child
 * is the mark. An icon-only control (a toolbar button whose `label` is its tooltip) is not read:
 * there the mark tells apart commands that share a verb (`Delete row`, `Delete column`). The icon
 * is compared by the name it was imported under, so an alias does not hide it.
 */
function findActionIcons(file: string, program: Node): Violation[] {
  const imports = importBindings(program)
  const violations: Violation[] = []
  const check = (node: Node, label: string | undefined, local: string | undefined) => {
    if (!label || !local) return
    const icons = expectedIcons(label)
    const icon = imports.get(local)?.imported ?? local
    if (icons && !icons.includes(icon)) {
      violations.push({
        rule: 'action-icon',
        file,
        line: lineOf(node),
        detail: `'${label}' with ${icon} → ${icons.join(' or ')}`,
      })
    }
  }
  walk(program, (node) => {
    if (node.type === 'ObjectExpression') {
      for (const property of node.properties as Node[]) {
        if (property.type !== 'ObjectProperty') continue
        if (!TOAST_ACTION_KEYS.has(propertyKeyName(property) ?? '')) continue
        const action = unwrap(property.value as Node)
        if (action?.type !== 'ObjectExpression') continue
        const retry = unmarkedToastRetry(action)
        if (retry) {
          violations.push({
            rule: 'action-icon',
            file,
            line: lineOf(action),
            detail: `'${retry}' with no icon → icon: RefreshCw`,
          })
        }
      }
      let label: string | undefined
      let icon: string | undefined
      let command = false
      for (const property of node.properties as Node[]) {
        const key =
          property.type === 'ObjectProperty' || property.type === 'ObjectMethod'
            ? propertyKeyName(property)
            : undefined
        if (key === 'onSelect' || key === 'href' || key === 'children') command = true
        if (property.type !== 'ObjectProperty') continue
        const value = unwrap(property.value as Node)
        if (key === 'label') label = stringValue(value)
        if (key === 'icon' && value?.type === 'Identifier') icon = value.name as string
      }
      if (command || (label !== undefined && NAME_ICONS.has(label))) check(node, label, icon)
      return
    }
    if (node.type !== 'JSXElement') return
    if (isUnmarkedRetry(node, imports)) {
      violations.push({
        rule: 'action-icon',
        file,
        line: lineOf(node),
        detail: `'${retryLabel(node)}' with no icon → ${
          imports.get(jsxElementName(node) ?? '')?.imported === 'Button'
            ? '<RefreshCw /> child'
            : 'leftIcon={RefreshCw}'
        }`,
      })
      return
    }
    const label = ownText(node) || undefined
    if (!label) return
    const iconAttribute = ICON_PROPS.map((prop) => attributeNamed(node, prop)).find(Boolean)
    const iconValue =
      iconAttribute?.value && (iconAttribute.value as Node).type === 'JSXExpressionContainer'
        ? attributeExpression(iconAttribute)
        : undefined
    if (iconValue?.type === 'Identifier') {
      check(node, label, iconValue.name as string)
      return
    }
    const childIcons = (node.children as Node[]).filter((child) => {
      if (child.type !== 'JSXElement' || (child.children as Node[]).length > 0) return false
      const name = jsxElementName(child)
      return name !== undefined && imports.get(name)?.source === '@sim/emcn/icons'
    })
    if (childIcons.length === 1) check(node, label, jsxElementName(childIcons[0]))
  })
  return violations
}

/**
 * An emcn `Button` (by its imported name) that is not icon-only: no `size='icon' | 'icon-sm'` and
 * no `iconPadding`. A spread or a computed `size` may make it one, so it is not counted; nor is a
 * `p-0` button, which is inline text (a timestamp, a page number) or an icon control sized by hand.
 */
function findLabelledButtons(file: string, program: Node): Violation[] {
  const imports = importBindings(program)
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const name = jsxElementName(node)
    if (!name) return
    const binding = imports.get(name)
    if (binding?.source !== '@sim/emcn' || binding.imported !== 'Button') return
    if (hasSpreadAttribute(node) || attributeNamed(node, 'iconPadding')) return
    if (/(?:^|\s)p-0(?:\s|$)/.test(classNameText(node))) return
    const size = attributeNamed(node, 'size')
    if (size) {
      const value = jsxAttributeText(size)
      if (value === undefined || ICON_BUTTON_SIZES.has(value)) return
    }
    violations.push({ rule: 'labelled-button', file, line: lineOf(node), detail: `<${name}>` })
  })
  return violations
}

/** A size, width or height utility with a number or arbitrary value: what resizes a control. */
const SIZE_UTILITY = /^(?:size|[hw]|min-[hw])-(?:\d|\[)/

/** Variants that enlarge a touch target on a phone, or size a pseudo-element, not the control. */
const HIT_TARGET_VARIANT = /(?:^|:)(?:max-sm|max-md|pointer-coarse|before|after):/

/** An emcn `Button` at one of the icon sizes, resized through its `className`. */
function findIconButtonResizes(file: string, program: Node): Violation[] {
  const imports = importBindings(program)
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const binding = imports.get(jsxElementName(node) ?? '')
    if (binding?.source !== '@sim/emcn' || binding.imported !== 'Button') return
    const size = attributeNamed(node, 'size')
    if (!size || !jsxAttributeTexts(size).some((text) => ICON_BUTTON_SIZES.has(text))) return
    const className = attributeNamed(node, 'className')
    for (const { text, line } of className ? stringChunks(className) : []) {
      for (const { token, line: tokenLine } of classTokens(text, line)) {
        if (
          SIZE_UTILITY.test(utilityOf(token)) &&
          !HIT_TARGET_VARIANT.test(variantPrefixOf(token))
        ) {
          violations.push({ rule: 'icon-button-resize', file, line: tokenLine, detail: token })
        }
      }
    }
  })
  return violations
}

/** A negative inline margin: the hand-written pull `edge` replaces. */
const NEGATIVE_INLINE_MARGIN = /^-m[lrxse]-/

/** emcn controls that take `edge` (`RowActionsTrigger` is `chip-chrome`'s, with the `Chip` it is built on). */
const EMCN_EDGE_CONTROLS = new Set(['Button', 'ChipDropdown', 'ChipDatePicker', 'RowActionsMenu'])

/** The app's own controls that take `edge`, by their imported name. */
const APP_EDGE_CONTROLS = new Set(['DateRangeFilter', 'SidebarRowAction'])

/**
 * A control that takes `edge` (an emcn `Button`, `ChipDropdown`, `ChipDatePicker` or
 * `RowActionsMenu`, the app's `DateRangeFilter` or `SidebarRowAction`) pulled onto a content edge
 * by a negative inline margin in its `className`.
 */
function findButtonEdges(file: string, program: Node): Violation[] {
  const imports = importBindings(program)
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const binding = imports.get(jsxElementName(node) ?? '')
    if (!binding) return
    const takesEdge =
      (binding.source === '@sim/emcn' && EMCN_EDGE_CONTROLS.has(binding.imported)) ||
      APP_EDGE_CONTROLS.has(binding.imported)
    if (!takesEdge) return
    const className = attributeNamed(node, 'className')
    for (const { text, line } of className ? stringChunks(className) : []) {
      for (const { token, line: tokenLine } of classTokens(text, line)) {
        if (!NEGATIVE_INLINE_MARGIN.test(utilityOf(token))) continue
        const detail = binding.imported === 'Button' ? token : `<${binding.imported}> ${token}`
        violations.push({ rule: 'button-edge', file, line: tokenLine, detail })
      }
    }
  })
  return violations
}

/**
 * Delete and Remove commands: the menu row paints them with `destructive`, never by hand. `Remove
 * from …` takes an item out of a container and keeps it (Leave's mark), so it is not destructive.
 */
const DESTRUCTIVE_LABEL = /^(?:Delete|Remove(?! from\b))\b/

/**
 * A `DropdownMenuItem` reading `Delete…`/`Remove…` without `variant='destructive'`, or a menu
 * action object (`label` beside `onSelect`) reading so without `destructive` or `variant`.
 */
function findDestructiveItems(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type === 'JSXElement' && jsxElementName(node) === 'DropdownMenuItem') {
      const text = ownText(node)
      if (!DESTRUCTIVE_LABEL.test(text)) return
      const variant = attributeNamed(node, 'variant')
      if (variant) {
        // A computed variant may well be `'destructive'`, so only a literal other variant counts.
        const values = jsxAttributeTexts(variant)
        if (!values.length || values.includes('destructive')) return
      }
      violations.push({ rule: 'destructive-item', file, line: lineOf(node), detail: text })
    } else if (node.type === 'ObjectExpression') {
      const keys = new Map<string, Node>()
      for (const property of node.properties as Node[]) {
        if (property.type === 'SpreadElement') return
        const key =
          property.type === 'ObjectProperty' || property.type === 'ObjectMethod'
            ? propertyKeyName(property)
            : undefined
        if (key) keys.set(key, property)
      }
      const label = stringValue(unwrap(keys.get('label')?.value as Node | undefined))
      if (!label || !DESTRUCTIVE_LABEL.test(label) || !keys.has('onSelect')) return
      if (keys.has('destructive') || keys.has('variant')) return
      violations.push({ rule: 'destructive-item', file, line: lineOf(node), detail: label })
    }
  })
  return violations
}

/** `useSettingsSubview`'s URL keys: each one names a `search-params.ts` constant, never a literal. */
const SUBVIEW_KEYS = new Set(['idParam', 'createParam'])

function findSubviewKeyLiterals(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (!isCallExpression(node)) return
    const callee = unwrap(node.callee as Node)
    if (callee?.type !== 'Identifier' || callee.name !== 'useSettingsSubview') return
    const options = unwrap((node.arguments as Node[])[0])
    if (options?.type !== 'ObjectExpression') return
    for (const property of options.properties as Node[]) {
      if (property.type !== 'ObjectProperty') continue
      const key = propertyKeyName(property)
      const value = unwrap(property.value as Node)
      if (!key || !SUBVIEW_KEYS.has(key)) continue
      if (value?.type === 'StringLiteral' || value?.type === 'TemplateLiteral') {
        violations.push({ rule: 'subview-key-literal', file, line: lineOf(property), detail: key })
      }
    }
  })
  return violations
}

/** emcn's legacy field primitives, which the workflow canvas still draws; everywhere else is chips. */
const LEGACY_FIELDS = new Set(['Input', 'Textarea', 'Combobox'])

/** The workflow editor and its read-only preview: the only surfaces on the legacy fields. */
const CANVAS_MODULE =
  /^apps\/sim\/app\/workspace\/\[workspaceId\]\/w\/(?:\[workflowId\]|components\/preview)\//

function findLegacyFields(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const statement of program.body as Node[]) {
    if (statement.type !== 'ImportDeclaration' || stringValue(statement.source) !== '@sim/emcn') {
      continue
    }
    for (const specifier of statement.specifiers as Node[]) {
      if (specifier.type !== 'ImportSpecifier') continue
      const imported = (specifier.imported as Node).name as string | undefined
      if (imported && LEGACY_FIELDS.has(imported)) {
        violations.push({ rule: 'legacy-field', file, line: lineOf(specifier), detail: imported })
      }
    }
  }
  return violations
}

/** An `@sim/auth-ui` import bound under another name (`AuthButton as Chip`). */
function findAuthUiAliases(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const statement of program.body as Node[]) {
    if (statement.type !== 'ImportDeclaration') continue
    if (stringValue(statement.source) !== '@sim/auth-ui') continue
    for (const specifier of statement.specifiers as Node[]) {
      if (specifier.type !== 'ImportSpecifier') continue
      const imported = (specifier.imported as Node).name as string | undefined
      const local = (specifier.local as Node).name as string
      if (imported === undefined || imported === local) continue
      violations.push({
        rule: 'auth-ui-alias',
        file,
        line: lineOf(specifier),
        detail: `${imported} as ${local}`,
      })
    }
  }
  return violations
}

/**
 * Where `editPausedReason` may be read: the workflow editor, whose writes go through the realtime
 * workflow connection, and the provider and context that set it.
 */
const OFFLINE_PAUSE_MODULE =
  /^apps\/sim\/app\/workspace\/\[workspaceId\]\/(?:w\/\[workflowId\]\/|providers\/workspace-permissions-(?:context|provider)\.tsx?$)/

/**
 * The deploy modal inside the editor: its tabs (API keys, chat, MCP tools, versions) save over
 * HTTP, so none of it pauses. The Deploy button that does pause gets its reason from
 * `panel/panel.tsx`, outside this folder.
 */
const OFFLINE_PAUSE_HTTP_ONLY =
  /^apps\/sim\/app\/workspace\/\[workspaceId\]\/w\/\[workflowId\]\/components\/panel\/components\/deploy\/components\/deploy-modal\//

function mayReadOfflinePause(path: string): boolean {
  return OFFLINE_PAUSE_MODULE.test(path) && !OFFLINE_PAUSE_HTTP_ONLY.test(path)
}

/** Each line naming `editPausedReason`, once. */
function findOfflinePauses(file: string, program: Node): Violation[] {
  const lines = new Set<number>()
  walk(program, (node) => {
    if (
      (node.type === 'Identifier' || node.type === 'JSXIdentifier') &&
      node.name === 'editPausedReason'
    ) {
      lines.add(lineOf(node))
    }
  })
  return [...lines].map((line) => ({
    rule: 'offline-pause',
    file,
    line,
    detail: 'editPausedReason',
  }))
}

/** The connection-aware flags `useUserPermissionsContext()` turns false while offline. */
const CONNECTION_FLAGS = new Set(['canEdit', 'canAdmin'])

function isPermissionsHookCall(
  node: Node | undefined,
  hook = 'useUserPermissionsContext'
): boolean {
  if (!node || !isCallExpression(node)) return false
  const callee = unwrap(node.callee as Node)
  return callee?.type === 'Identifier' && callee.name === hook
}

/**
 * Reads of `canEdit`/`canAdmin` off the permissions context: a member read on the hook's call, on
 * `userPermissions`, or on a name bound to the hook's result, and a destructure of the hook's
 * result (or of such a name) that takes the flag under its own key.
 */
function findConnectionFlagReads(file: string, program: Node): Violation[] {
  const holders = new Set(['userPermissions'])
  const violations: Violation[] = []
  const report = (node: Node, flag: string) =>
    violations.push({ rule: 'offline-pause', file, line: lineOf(node), detail: flag })
  walk(program, (node) => {
    const id = node.id as Node | undefined
    if (node.type === 'VariableDeclarator' && id?.type === 'Identifier') {
      if (isPermissionsHookCall(unwrap(node.init as Node))) holders.add(id.name as string)
    }
    // `const { userPermissions: perms } = useWorkspacePermissionsContext()` binds the same object.
    if (
      node.type === 'VariableDeclarator' &&
      id?.type === 'ObjectPattern' &&
      isPermissionsHookCall(unwrap(node.init as Node), 'useWorkspacePermissionsContext')
    ) {
      for (const property of id.properties as Node[]) {
        const value = property.value as Node | undefined
        if (
          property.type === 'ObjectProperty' &&
          propertyKeyName(property) === 'userPermissions' &&
          value?.type === 'Identifier'
        ) {
          holders.add(value.name as string)
        }
      }
    }
  })
  walk(program, (node) => {
    if (node.type === 'VariableDeclarator' && (node.id as Node).type === 'ObjectPattern') {
      const init = unwrap(node.init as Node)
      const fromContext =
        isPermissionsHookCall(init) ||
        (init?.type === 'Identifier' && holders.has(init.name as string))
      if (!fromContext) return
      for (const property of (node.id as Node).properties as Node[]) {
        const key = property.type === 'ObjectProperty' ? propertyKeyName(property) : undefined
        if (key && CONNECTION_FLAGS.has(key)) report(property, key)
      }
      return
    }
    if (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression') return
    if (node.computed) return
    const flag = (node.property as Node).name as string | undefined
    if (!flag || !CONNECTION_FLAGS.has(flag)) return
    const object = unwrap(node.object as Node)
    const readsContext =
      isPermissionsHookCall(object) ||
      (object?.type === 'Identifier' && holders.has(object.name as string)) ||
      ((object?.type === 'MemberExpression' || object?.type === 'OptionalMemberExpression') &&
        (object.property as Node).name === 'userPermissions')
    if (readsContext) report(node, flag)
  })
  return violations
}

/** The glyphs that read as "go there" at the end of a row. */
const ROW_ARROWS = new Set(['ArrowRight', 'ArrowUpRight', 'ChevronRight'])

/** `row-arrow`: an `ActivityRow` that ends in an arrow, written inline or bound to a name. */
function findRowArrows(file: string, program: Node): Violation[] {
  const bound = new Map<string, Node>()
  walk(program, (node) => {
    const id = node.id as Node | undefined
    if (node.type === 'VariableDeclarator' && id?.type === 'Identifier' && node.init) {
      bound.set(id.name as string, node.init as Node)
    }
  })
  const arrowOf = (value: Node | undefined): string | undefined => {
    let current = unwrap(value)
    if (current?.type === 'Identifier') current = unwrap(bound.get(current.name as string))
    if (current?.type !== 'JSXElement') return undefined
    const name = jsxElementName(current)
    return name && ROW_ARROWS.has(name) ? name : undefined
  }
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement' || jsxElementName(node) !== 'ActivityRow') return
    for (const prop of ['textMetadata', 'actions']) {
      const arrow = arrowOf(attributeExpression(attributeNamed(node, prop)))
      if (arrow) {
        violations.push({
          rule: 'row-arrow',
          file,
          line: lineOf(node),
          detail: `${prop}={<${arrow}>}`,
        })
      }
    }
  })
  return violations
}

/** `modal-open-props`: an `isOpen` field in a props type of a file that renders a chip modal. */
function findModalOpenProps(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'TSPropertySignature') return
    const key = node.key as Node
    if (key.type === 'Identifier' && key.name === 'isOpen') {
      violations.push({ rule: 'modal-open-props', file, line: lineOf(node), detail: 'isOpen' })
    }
  })
  return violations
}

/** The routes `WorkspaceChrome` frames: its content pane is each page's `main` landmark. */
const CHROME_ROUTES = /^apps\/sim\/app\/(?:workspace\/\[workspaceId\]|o\/\[organizationId\])\//

/**
 * The modules under {@link CHROME_ROUTES} that own a `main`: the chrome, the shells replacing it,
 * and the standalone quick chat's page, which renders outside the chrome. Each holds only that
 * `main`'s component, so no other `main` can slip in beside it.
 */
const MAIN_OWNERS = new Set([
  'apps/sim/app/workspace/[workspaceId]/components/workspace-chrome/workspace-chrome.tsx',
  'apps/sim/app/workspace/[workspaceId]/components/workspace-access-denied.tsx',
  'apps/sim/app/o/[organizationId]/components/organization-access-denied.tsx',
  'apps/sim/app/o/[organizationId]/components/standalone-conversation-main.tsx',
])

/** A `<main>`, or any element with `role='main'`, inside the chrome's routes. */
function findMainLandmarks(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const isMain =
      jsxElementName(node) === 'main' ||
      stringValue(attributeExpression(attributeNamed(node, 'role'))) === 'main'
    if (!isMain) return
    violations.push({ rule: 'main-landmark', file, line: lineOf(node), detail: '<main>' })
  })
  return violations
}

const CHECKS: Array<Check<ComponentsRule>> = [
  {
    // Components and hooks take too many declaration forms for a reliable text gate.
    wants: (f) => f.inSim && !f.test,
    find: (f, program) => findInlineProps(f.path, program),
  },
  {
    wants: (f) => f.inSim && !f.test && f.source.includes('useSettingsSubview('),
    find: (f, program) => findSubviewKeyLiterals(f.path, program),
  },
  {
    wants: (f) =>
      (f.inSim || f.shell) &&
      !f.test &&
      !CANVAS_MODULE.test(f.path) &&
      /\b(?:Input|Textarea|Combobox)\b/.test(f.source) &&
      f.source.includes('@sim/emcn'),
    find: (f, program) => findLegacyFields(f.path, program),
  },
  {
    wants: (f) => !f.test && f.source.includes('@sim/auth-ui') && /\bas\b/.test(f.source),
    find: (f, program) => findAuthUiAliases(f.path, program),
  },
  {
    wants: (f) => (f.chrome || f.styled) && f.tsx && /\btitle=/.test(f.source),
    find: (f, program) => findNativeTitles(f.path, program),
  },
  {
    wants: (f) =>
      (f.chrome || f.styled) && f.tsx && /\biconOnly\b|['"`]icon(?:-sm)?['"`]/.test(f.source),
    find: (f, program) => findUnlabelledIconControls(f.path, program),
  },
  {
    wants: (f) => (f.chrome || f.styled) && f.tsx && f.source.includes('Tooltip.Content'),
    find: (f, program) => findRepeatedTooltipLabels(f.path, program),
  },
  {
    wants: (f) => f.ui && f.tsx && /<label\b|<Checkbox\b|<DropdownMenuContent/.test(f.source),
    find: (f, program) => findHandBuiltParts(f.path, program, f.source),
  },
  {
    wants: (f) =>
      f.ui &&
      f.tsx &&
      f.source.includes('<ActivityRow') &&
      /Arrow(?:Up)?Right|ChevronRight/.test(f.source),
    find: (f, program) => findRowArrows(f.path, program),
  },
  {
    wants: (f) =>
      f.ui && f.tsx && /<Chip(?:Confirm)?Modal\b/.test(f.source) && /\bisOpen\??:/.test(f.source),
    find: (f, program) => findModalOpenProps(f.path, program),
  },
  {
    wants: (f) => f.ui && f.tsx && /<(?:select|input)\b/.test(f.source),
    find: (f, program) => findNativeControls(f.path, program),
  },
  {
    wants: (f) => f.ui && f.tsx && /\b(?:Chip(?:Link)?|RowActionsTrigger)\b/.test(f.source),
    find: (f, program) => findChipChrome(f.path, program),
  },
  {
    wants: (f) =>
      f.ui &&
      f.tsx &&
      /role=['"{]+alert/.test(f.source) &&
      !f.path.startsWith('apps/sim/components/resource-states/') &&
      !f.source.includes('@sim/auth-ui'),
    find: (f, program) => findHandAlerts(f.path, program),
  },
  {
    wants: (f) =>
      f.ui &&
      f.tsx &&
      /role=['"{]+(?:progressbar|meter)|<Progress\b/.test(f.source) &&
      !PROGRESS_OWNERS.includes(f.path),
    find: (f, program) => findHandProgress(f.path, program),
  },
  {
    wants: (f) => f.chrome && /animate-pulse|Skeleton|Loading/.test(f.source),
    find: (f, program) => findLoadingStates(f.path, program),
  },
  {
    wants: (f) => f.ui && f.tsx && /on(?:Mouse|Pointer)(?:Enter|Over)=/.test(f.source),
    find: (f, program) => findHoverOpens(f.path, program),
  },
  {
    wants: (f) => f.chrome && /\bicon|Icon=|@sim\/emcn\/icons|Try again|Retry/.test(f.source),
    find: (f, program) => findActionIcons(f.path, program),
  },
  {
    wants: (f) => f.ui && f.tsx && !CANVAS_MODULE.test(f.path) && /\bButton\b/.test(f.source),
    find: (f, program) => findLabelledButtons(f.path, program),
  },
  {
    wants: (f) =>
      (f.chrome || f.styled) &&
      f.tsx &&
      /['"`]icon(?:-sm)?['"`]/.test(f.source) &&
      /\bButton\b/.test(f.source),
    find: (f, program) => findIconButtonResizes(f.path, program),
  },
  {
    wants: (f) =>
      (f.chrome || f.styled) &&
      f.tsx &&
      /\b(?:Button|ChipDropdown|ChipDatePicker|RowActionsMenu|DateRangeFilter|SidebarRowAction)\b/.test(
        f.source
      ),
    find: (f, program) => findButtonEdges(f.path, program),
  },
  {
    wants: (f) => f.chrome && /\b(?:Delete|Remove)\b/.test(f.source),
    find: (f, program) => findDestructiveItems(f.path, program),
  },
  {
    wants: (f) => f.inSim && !mayReadOfflinePause(f.path) && f.source.includes('editPausedReason'),
    find: (f, program) => findOfflinePauses(f.path, program),
  },
  {
    wants: (f) =>
      f.inSim &&
      !f.test &&
      !mayReadOfflinePause(f.path) &&
      /\bcan(?:Edit|Admin)\b/.test(f.source) &&
      /useUserPermissionsContext|userPermissions/.test(f.source),
    find: (f, program) => findConnectionFlagReads(f.path, program),
  },
  {
    wants: (f) =>
      f.tsx &&
      !f.test &&
      CHROME_ROUTES.test(f.path) &&
      !MAIN_OWNERS.has(f.path) &&
      /<main\b|role=\{?['"`]main['"`]/.test(f.source),
    find: (f, program) => findMainLandmarks(f.path, program),
  },
]

export const COMPONENTS: RuleSet<ComponentsRule> = { fixes: FIXES, checks: CHECKS }
