/**
 * Compound modal surface for compact "invite / share / connect" style flows.
 *
 * `ChipModal` owns the panel chrome (outer ring, inner surface, header
 * separator, footer separator + tinted footer bar) and the underlying Radix
 * dialog lifecycle. Compose `ChipModalHeader` / `ChipModalBody` /
 * `ChipModalFooter` inside it and drop your controls in as children.
 *
 * Body items are declared via the polymorphic `ChipModalField`. Each field
 * picks a `type` (`'input'`, `'email'`, `'textarea'`, `'dropdown'`, `'copy'`,
 * `'file'`, `'emails'`, or `'custom'`) and the field owns all chrome
 * internally — consumers describe intent, never styling. Custom is the escape
 * hatch for arbitrary content (e.g. an `InfoCard`, a `TagInput`).
 *
 * @example
 * ```tsx
 * <ChipModal open={open} onOpenChange={setOpen} srTitle='Invite team members'>
 *   <ChipModalHeader onClose={() => setOpen(false)}>Invite team members</ChipModalHeader>
 *   <ChipModalBody>
 *     <ChipModalField
 *       type='dropdown'
 *       title='Invite as'
 *       value={role}
 *       onChange={setRole}
 *       options={ROLE_OPTIONS}
 *     />
 *     <ChipModalField type='custom' title='Emails'>
 *       <TagInput items={items} onAdd={add} onRemove={remove} variant='block' />
 *     </ChipModalField>
 *   </ChipModalBody>
 *   <ChipModalFooter
 *     onCancel={() => setOpen(false)}
 *     primaryAction={{ label: 'Send invites', onClick: send }}
 *   />
 * </ChipModal>
 * ```
 */

'use client'

import * as React from 'react'
import { Eye, EyeOff, X } from '../../icons'
import { cn } from '../../lib/cn'
import { isImeKeyEvent } from '../../lib/keyboard'
import { Button } from '../button/button'
import { ChipCopyInput } from '../chip-copy-input/chip-copy-input'
import { ChipDropdown, type ChipDropdownOption } from '../chip-dropdown/chip-dropdown'
import { ChipEmailsInput, type ChipEmailsInputProps } from '../chip-emails-input/chip-emails-input'
import { ChipInput } from '../chip-input/chip-input'
import { ChipTextarea } from '../chip-textarea/chip-textarea'
import { Chip, type ChipProps } from '../chip/chip'
import { chipContentIconClass, chipContentLabelClass, focusRingClass } from '../chip/chrome'
import { FieldError } from '../field-error/field-error'
import { Label } from '../label/label'
import { focusFirstTextInputIn, isElementVisible } from '../modal/auto-focus'
import { ModalEditContext } from '../modal/edits'
import { Modal, ModalContent, useModalDismissDisabled } from '../modal/modal'
import { OverflowText } from '../overflow-text/overflow-text'
import { sectionTitleClassName } from '../page-heading/page-heading'
import { Spinner } from '../spinner/spinner'

/**
 * The modal's hairline divider, for body sections (e.g. a settings band below a
 * prompt) instead of re-deriving the `h-px bg-[var(--border)]` string. The
 * header and footer draw no line: 24px of space separates them from the body.
 */
export function ChipModalSeparator({ className }: { className?: string }) {
  return <div className={cn('h-px bg-[var(--border)]', className)} />
}

/** The footer's primary and confirm action: at least 96px wide, its label centred. */
const MODAL_PRIMARY_CLASS = 'min-w-24 justify-center'

/** Why a control is disabled while a change is still in flight. */
export const BUSY_DISABLED_REASON = 'Wait for the current change to finish'

const CHIP_MODAL_DEFAULT_ACTION_SELECTOR =
  '[data-chip-modal-default-action]:not([disabled]):not([aria-disabled="true"])'
const CHIP_MODAL_SUBMIT_ACTION_SELECTOR =
  '[data-chip-modal-submit-action]:not([disabled]):not([aria-disabled="true"])'
const CHIP_MODAL_DISMISS_ACTION_SELECTOR =
  '[data-chip-modal-dismiss-action]:not([disabled]):not([aria-disabled="true"])'
const CHIP_MODAL_INPUT_TYPES_WITH_OWN_ENTER = new Set([
  'button',
  'checkbox',
  'color',
  'date',
  'datetime-local',
  'file',
  'hidden',
  'month',
  'radio',
  'range',
  'reset',
  'submit',
  'time',
  'week',
])

function isPlainEnter(event: React.KeyboardEvent): boolean {
  return (
    event.key === 'Enter' &&
    !event.defaultPrevented &&
    !event.repeat &&
    !isImeKeyEvent(event) &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  )
}

function findFocusableAction(content: HTMLElement, selector: string): HTMLElement | null {
  return (
    Array.from(content.querySelectorAll<HTMLElement>(selector)).find(
      (element) => isElementVisible(element) && !element.closest('[aria-hidden="true"], [inert]')
    ) ?? null
  )
}

function findVisibleDefaultPolicy(content: HTMLElement): string | null {
  const shell = Array.from(
    content.querySelectorAll<HTMLElement>('[data-chip-modal-default-policy]')
  ).find(
    (element) => isElementVisible(element) && !element.closest('[aria-hidden="true"], [inert]')
  )
  return shell?.getAttribute('data-chip-modal-default-policy') ?? null
}

/**
 * Moves initial focus according to the modal's declared default-action policy.
 * Editable text controls remain first because typing is the natural first step
 * in a form. Otherwise the declared action receives focus, so native button
 * keyboard behavior owns Enter while that button is focused. A disabled default
 * falls back to the safe dismiss action; a `none` policy focuses the dialog
 * itself so no button is accidentally armed.
 */
export function focusChipModalContent(content: HTMLElement | null): void {
  if (!content) return
  if (focusFirstTextInputIn(content)) return

  const policy = findVisibleDefaultPolicy(content)
  const target =
    policy === 'none'
      ? content
      : (findFocusableAction(content, CHIP_MODAL_DEFAULT_ACTION_SELECTOR) ??
        findFocusableAction(content, CHIP_MODAL_DISMISS_ACTION_SELECTOR) ??
        content)

  target.focus()
  if (document.activeElement !== target) content.focus()
}

function focusChipModalDefaultAction(event: Event): void {
  event.preventDefault()
  focusChipModalContent(event.currentTarget as HTMLElement | null)
}

function keepFocusOnOpen(event: Event): void {
  event.preventDefault()
}

/**
 * Supplies implicit submission for single-line custom inputs that are not a
 * {@link ChipModalField}. Canonical fields handle Enter at the control so they
 * can support `submitOnEnter`; this content-level fallback is
 * intentionally narrow and yields to native forms and controls that own Enter
 * (tag inputs, comboboxes, buttons, textareas, and rich editors).
 */
function handleChipModalEnter(event: React.KeyboardEvent<HTMLDivElement>): void {
  if (!isPlainEnter(event)) return

  const target = event.target
  if (!(target instanceof HTMLInputElement) || !event.currentTarget.contains(target)) return
  if (
    target.form ||
    target.disabled ||
    target.readOnly ||
    CHIP_MODAL_INPUT_TYPES_WITH_OWN_ENTER.has(target.type) ||
    target.hasAttribute('list') ||
    target.hasAttribute('aria-autocomplete') ||
    target.hasAttribute('aria-haspopup') ||
    target.closest(
      '[data-chip-modal-enter-owner], [role="combobox"], [role="listbox"], [role="menu"]'
    )
  ) {
    return
  }

  const action = findFocusableAction(event.currentTarget, CHIP_MODAL_SUBMIT_ACTION_SELECTOR)
  if (!action) return
  event.preventDefault()
  event.stopPropagation()
  action.click()
}

interface ChipModalProps {
  /** Controlled open state. */
  open: boolean
  /** Open-state change handler. */
  onOpenChange: (open: boolean) => void
  /** Screen-reader title for the underlying dialog. */
  srTitle?: string
  /** ID of concise body copy that describes the dialog's purpose. */
  'aria-describedby'?: string
  /**
   * Panel width preset. Matches the underlying `Modal` widths exactly:
   * `sm` 440 · `md` 560 · `lg` 760 · `xl` 800 · `full` 1200 (px max, `w-[90vw]`
   * on smaller viewports). Defaults to `'md'`.
   * @default 'md'
   */
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'full'
  /**
   * Holds the panel at the modal's maximum height (84vh) instead of sizing it to
   * its content: for a canvas or diff that fills the body, or tabs whose
   * switching must not resize the dialog. `full` always holds it.
   * @default size === 'full'
   */
  fixedHeight?: boolean
  /** Optional className forwarded to the outer panel ring. */
  className?: string
  /**
   * Refuses every exit while an action is in flight — Escape, outside-click,
   * the header close button, and the footer Cancel. Stating it once here is the
   * point: disabling only the buttons leaves Escape and outside-click open,
   * which reads as handled without being handled.
   * @default false
   */
  dismissDisabled?: boolean
  /**
   * Whether opening moves focus into the modal. Set `false` for a modal the
   * user did not ask for, such as a prompt a web page raised: typing meant for
   * whatever had focus never lands in it, and the user clicks into it instead.
   * @default true
   */
  focusOnOpen?: boolean
  children?: React.ReactNode
}

/**
 * Shared modal chrome and Enter-key policy. Native windows can host this
 * surface directly when the operating system owns the dialog lifecycle.
 * Web dialogs use it through {@link ChipModal}.
 */
export const ChipModalSurface = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, children, onKeyDown, ...props }, ref) => (
  // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- catches Enter as it bubbles from the modal's fields
  <div
    ref={ref}
    className={cn(
      'flex min-h-0 w-full flex-col rounded-2xl border border-[var(--border-control)] bg-[var(--surface-popup)] text-control shadow-overlay',
      className
    )}
    onKeyDown={(event) => {
      onKeyDown?.(event)
      handleChipModalEnter(event)
    }}
    {...props}
  >
    <div className='flex min-h-0 flex-1 flex-col overflow-hidden rounded-[inherit]'>{children}</div>
  </div>
))

ChipModalSurface.displayName = 'ChipModalSurface'

interface ChipModalDescriptionProps {
  id?: string
  children?: React.ReactNode
}

/** Canonical message copy shared by web confirmations and native dialog hosts: 14/22 in the muted ink. */
export function ChipModalDescription({ id, children }: ChipModalDescriptionProps) {
  return (
    <p
      id={id}
      className='px-2 text-sm leading-body break-words whitespace-pre-wrap text-[var(--text-muted)]'
    >
      {children}
    </p>
  )
}

/**
 * What a {@link ChipModalFooter} needs from its modal to own a returned promise: closing it,
 * locking every dismiss path while the work runs, and the open session a late settle checks.
 */
interface ChipModalControl {
  open: boolean
  close: () => void
  setBusy: (busy: boolean) => void
  /** Bumped on close, so work that settles after the dialog closed (or reopened) is ignored. */
  session: React.RefObject<number>
  /**
   * Calls `listener` whenever the person types in one of the modal's own fields or picks a value in
   * an emcn checkbox, switch, dropdown or combobox inside it; returns the unsubscribe.
   */
  subscribeToEdits: (listener: () => void) => () => void
}

const ChipModalControlContext = React.createContext<ChipModalControl | null>(null)

/**
 * Root component. Wraps the Radix dialog and renders the panel chrome.
 * Subcomponents (`ChipModalHeader`, `ChipModalBody`, `ChipModalField`,
 * `ChipModalFooter`) are composed as children. The `size` is forwarded to the
 * underlying `ModalContent` so the panel width matches a plain `Modal` of the
 * same size — the inner ring just fills it.
 */
function ChipModal({
  open,
  onOpenChange,
  srTitle = 'Dialog',
  size = 'md',
  fixedHeight = size === 'full',
  className,
  dismissDisabled = false,
  focusOnOpen = true,
  children,
  'aria-describedby': ariaDescribedBy,
}: ChipModalProps) {
  const [busy, setBusy] = React.useState(false)
  const session = React.useRef(0)
  const [editListeners] = React.useState(() => new Set<() => void>())
  // In the commit phase, so no settle can land between the closing commit and the bump.
  React.useLayoutEffect(() => {
    if (!open) session.current += 1
  }, [open])
  if (!open && busy) setBusy(false)
  const notifyEdit = React.useCallback(() => {
    for (const listener of editListeners) listener()
  }, [editListeners])
  const control = React.useMemo<ChipModalControl>(
    () => ({
      open,
      close: () => onOpenChange(false),
      setBusy,
      session,
      subscribeToEdits: (listener) => {
        editListeners.add(listener)
        return () => {
          editListeners.delete(listener)
        }
      },
    }),
    [open, onOpenChange, editListeners]
  )

  return (
    <Modal open={open} onOpenChange={onOpenChange}>
      <ModalContent
        srTitle={srTitle}
        size={size}
        dismissDisabled={dismissDisabled || busy}
        onOpenAutoFocus={focusOnOpen ? focusChipModalDefaultAction : keepFocusOnOpen}
        aria-describedby={ariaDescribedBy}
      >
        <ChipModalControlContext.Provider value={control}>
          <ModalEditContext.Provider value={notifyEdit}>
            <ChipModalSurface
              className={cn(fixedHeight && 'h-[84vh]', className)}
              onInput={(event) => {
                // React bubbles events through portals: typing in a nested dialog or a menu's
                // search box is not an edit of this modal's fields.
                if (event.target instanceof Node && event.currentTarget.contains(event.target))
                  notifyEdit()
              }}
            >
              {children}
            </ChipModalSurface>
          </ModalEditContext.Provider>
        </ChipModalControlContext.Provider>
      </ModalContent>
    </Modal>
  )
}

ChipModal.displayName = 'ChipModal'

interface ChipModalHeaderProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Optional leading icon. Pass `null`/omit for a title-only header. */
  icon?: React.ComponentType<{ className?: string }> | null
  /** Invoked when the trailing close button is activated. Always rendered. */
  onClose: () => void
  /**
   * Disables the trailing close button. Combines with
   * {@link ChipModalProps.dismissDisabled}, which also blocks Escape and
   * outside-click — prefer that for an in-flight operation.
   */
  closeDisabled?: boolean
  /**
   * Why `closeDisabled` holds the dialog open, when it is not an action in flight.
   * @default 'Wait for the current change to finish'
   */
  closeDisabledReason?: string
  /**
   * The dialog's message, a {@link ChipModalDescription}, stacked 6px under the title. A dialog
   * with no body after it passes `className='pb-6'` so the footer keeps its 24px.
   */
  description?: React.ReactNode
  /**
   * Lets a text title wrap to a second line instead of fading out on one, for a confirm whose
   * title names a person or an email that must stay readable.
   * @default false
   */
  wrapTitle?: boolean
}

/**
 * Header row with optional leading icon, title, and a trailing close button, on
 * the dialog's 24px inset, with an optional message under the title.
 */
const ChipModalHeader = React.forwardRef<HTMLDivElement, ChipModalHeaderProps>(
  (
    {
      className,
      children,
      icon: Icon = null,
      onClose,
      closeDisabled,
      closeDisabledReason = BUSY_DISABLED_REASON,
      description,
      wrapTitle = false,
      ...props
    },
    ref
  ) => {
    const dismissDisabled = useModalDismissDisabled()
    return (
      <div ref={ref} className={cn('flex flex-col', className)} {...props}>
        <div
          className={cn(
            'flex min-w-0 justify-between gap-4 px-6 pt-6',
            wrapTitle ? 'items-start' : 'items-center'
          )}
        >
          <div className='flex min-w-0 items-center gap-2'>
            {Icon ? <Icon className={chipContentIconClass} /> : null}
            {wrapTitle ? (
              <span
                className={cn(
                  'line-clamp-2 min-w-0 [overflow-wrap:anywhere] text-[var(--text-body)]',
                  sectionTitleClassName
                )}
              >
                {children}
              </span>
            ) : typeof children === 'string' || typeof children === 'number' ? (
              <OverflowText
                label={String(children)}
                className={cn(chipContentLabelClass, sectionTitleClassName)}
              />
            ) : (
              <span className={cn(chipContentLabelClass, sectionTitleClassName)}>{children}</span>
            )}
          </div>
          <Button
            type='button'
            aria-label='Close'
            variant='quiet'
            size='icon'
            onClick={onClose}
            disabled={closeDisabled || dismissDisabled}
            disabledReason={closeDisabled ? closeDisabledReason : BUSY_DISABLED_REASON}
            edge='end'
            className='-my-1'
          >
            <X className='size-4' />
          </Button>
        </div>
        {description ? <div className='px-4 pt-1.5'>{description}</div> : null}
      </div>
    )
  }
)

ChipModalHeader.displayName = 'ChipModalHeader'

/**
 * Body container. Applies the panel's standard vertical spacing between
 * fields and matching horizontal gutter. Scrolls internally when the modal
 * content exceeds the viewport cap (`max-h-[84vh]` on `ModalContent`), so
 * header and footer stay pinned.
 */
interface ChipModalBodyProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Removes the field gutter and scrolling chrome for one edge-to-edge surface. */
  fullBleed?: boolean
  /**
   * For content without the field gutter (`flush` fields, code editors): the body itself sits on
   * the dialog's 24px inset, so that content still lines up with the header, tabs and footer.
   * @default false
   */
  flush?: boolean
}

const ChipModalBody = React.forwardRef<HTMLDivElement, ChipModalBodyProps>(
  ({ className, fullBleed = false, flush = false, ...props }, ref) => (
    <div
      ref={ref}
      data-chip-modal-body=''
      className={cn(
        'flex min-h-0 flex-1 flex-col',
        fullBleed
          ? 'mt-6 overflow-hidden'
          : cn(
              'gap-5 overflow-x-hidden overflow-y-auto pt-6 pb-6 [[data-chip-modal-tabs]+&]:pt-5',
              flush ? 'px-6' : 'px-4'
            ),
        className
      )}
      {...props}
    />
  )
)

ChipModalBody.displayName = 'ChipModalBody'

/**
 * A tabbed dialog's tab row, between the header and {@link ChipModalBody}. It stays put while
 * only the active tab's panel scrolls, and sits on the dialog's 24px inset with the header,
 * the fields and the footer.
 */
const ChipModalTabs = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div
      ref={ref}
      data-chip-modal-tabs=''
      className={cn('flex min-w-0 shrink-0 items-center gap-2 px-6 pt-6', className)}
      {...props}
    />
  )
)

ChipModalTabs.displayName = 'ChipModalTabs'

/**
 * Option entry for the `dropdown` branch of {@link ChipModalField}. Aliases the
 * canonical {@link ChipDropdownOption} so the modal dropdown stays in lockstep
 * with `ChipDropdown` (gains the optional leading `icon`).
 */
type ChipModalDropdownOption<T extends string = string> = ChipDropdownOption<T>

/**
 * Props shared by every {@link ChipModalField} branch.
 */
interface ChipModalFieldBaseProps {
  /** Field title rendered above the control. */
  title: React.ReactNode
  /** Optional field actions beside the title, outside its label. */
  titleActions?: React.ReactNode
  /**
   * Renders the {@link Label} `required` marker after the title and sets `aria-required` on the
   * underlying control. Pass it on every field the form can't submit without, even when every
   * field is required; never on an optional one.
   * @default false
   */
  required?: boolean
  /** Inline error message rendered below the control. Takes precedence over `hint`. */
  error?: React.ReactNode
  /**
   * Helper text rendered below the control when there is no active `error`.
   * Use for format hints, constraints, or contextual guidance.
   * @example hint='Lowercase letters, numbers, and hyphens (e.g. my-skill)'
   */
  hint?: React.ReactNode
  /** Disables the underlying control. */
  disabled?: boolean
  /**
   * Drops the field's horizontal gutter so it can sit flush against a
   * container that already owns its padding.
   * @default false
   */
  flush?: boolean
  /** Forwarded to the field wrapper. */
  className?: string
}

/**
 * Enter-submit behavior shared by the single-line field types (`input`,
 * `email`). Both fire the modal's {@link ChipModalFooter} primary action
 * (unless it's disabled) on Enter by default, so a plain modal submits on Enter
 * with no wiring.
 */
interface ChipModalSingleLineEnterProps {
  /**
   * Opts this field out of the automatic Enter-submits-the-primary-action
   * behavior. Set `false` for a config knob that lives inside a larger form
   * (e.g. a "number of runs" input in a scheduling modal) where Enter firing
   * the modal's primary action would submit prematurely.
   * @default true
   */
  submitOnEnter?: boolean
}

interface ChipModalInputFieldProps extends ChipModalFieldBaseProps, ChipModalSingleLineEnterProps {
  type: 'input'
  value: string
  onChange: (value: string) => void
  placeholder?: string
  maxLength?: number
  autoComplete?: string
  /**
   * Native input type override. Defaults to `'text'`.
   *
   * `'password'` renders the field's canonical secret treatment — masked while
   * unfocused, revealed while focused, plus an eye toggle — rather than a plain
   * native password input. See {@link ChipModalPasswordControl}.
   */
  inputType?: 'text' | 'password' | 'url' | 'tel' | 'search' | 'number'
  /**
   * Virtual-keyboard hint, independent of {@link inputType}.
   *
   * A field holding a number usually wants `inputMode='numeric'` on a `'text'` input
   * rather than `inputType='number'`: the numeric type renders the browser's stepper,
   * which paints its own chrome inside a flat chip surface, and reports `''` for any
   * value it considers invalid — so the caller cannot tell an empty field from a
   * rejected keystroke.
   */
  inputMode?: 'numeric' | 'decimal' | 'tel'
  /**
   * Renders the value in the monospace stack (`font-mono`). Use for
   * code-like values (identifiers, keys, snippets) where the proportional
   * stack hurts legibility.
   * @default false
   */
  mono?: boolean
}

interface ChipModalEmailFieldProps extends ChipModalFieldBaseProps, ChipModalSingleLineEnterProps {
  type: 'email'
  value: string
  onChange: (value: string) => void
  placeholder?: string
  autoComplete?: string
}

interface ChipModalTextareaFieldBaseProps extends ChipModalFieldBaseProps {
  type: 'textarea'
  value: string
  placeholder?: string
  maxLength?: number
  rows?: number
  /** Min visible height in pixels. */
  minHeight?: number
  /**
   * Whether the textarea is user-resizable. Defaults to `false`.
   * Enable for long-form content (e.g. markdown instructions) where
   * the user benefits from controlling height.
   */
  resizable?: boolean
  /**
   * Renders the value in the monospace stack (`font-mono`). Use for
   * code-like content (JSON payloads, env blobs) where alignment and
   * character distinction matter.
   * @default false
   */
  mono?: boolean
}

/**
 * `viewOnly` renders the textarea as a view-only record: read-only at full
 * opacity with the default cursor — the user can still read and select,
 * unlike a greyed-out disabled control. The multi-line sibling of
 * `type='copy'`. View-only fields take no `onChange`; editable fields
 * require it.
 */
type ChipModalTextareaFieldProps = ChipModalTextareaFieldBaseProps &
  ({ viewOnly?: false; onChange: (value: string) => void } | { viewOnly: true; onChange?: never })

interface ChipModalCopyFieldProps extends ChipModalFieldBaseProps {
  type: 'copy'
  /** The read-only value displayed and copied. */
  value: string
  /**
   * Accessible label and tooltip for the trailing copy button.
   * @default 'Copy'
   */
  copyLabel?: string
}

interface ChipModalDropdownFieldProps<T extends string = string> extends ChipModalFieldBaseProps {
  type: 'dropdown'
  value: T | undefined
  onChange: (value: T) => void
  options: ReadonlyArray<ChipModalDropdownOption<T>>
  placeholder?: string
  align?: 'start' | 'center' | 'end'
}

interface ChipModalFileFieldProps extends ChipModalFieldBaseProps {
  type: 'file'
  /** Called with the selected or dropped files. */
  onChange: (files: File[]) => void
  /** `accept` attribute forwarded to the native file input (e.g. `'image/*'`, `'.csv'`). */
  accept?: string
  /** Allow selecting multiple files. Defaults to `false`. */
  multiple?: boolean
  /**
   * Primary call-to-action rendered inside the drop zone. Defaults to
   * `'Drop files here or click to browse'`. Pass a dynamic value to reflect a
   * current selection (e.g. `'Uploaded data.json — click or drop to replace'`).
   */
  label?: string
  /**
   * Secondary line inside the drop zone — accepted formats / size limits. Omit
   * for a single-line zone.
   */
  description?: React.ReactNode
  /**
   * Renders a spinner inside the drop zone and blocks further picks while an
   * async import/upload is in flight. Use for slow selections (zip extraction,
   * remote fetches) where the zone would otherwise look idle. Pair with a
   * `label` such as `'Importing…'` for an explicit status line.
   * @default false
   */
  loading?: boolean
}

/**
 * The emails field is a thin row wrapper over {@link ChipEmailsInput} — the
 * control's own props (`value`, `onChange`, `validate`, `allowDomains`,
 * `placeholder`, …) pass straight through, so they are declared in one place.
 * `variant` is not forwarded: the field always uses the tall `block` chip
 * surface so it stacks as a peer with `textarea` fields.
 */
interface ChipModalEmailsFieldProps
  extends ChipModalFieldBaseProps, Omit<ChipEmailsInputProps, 'id'> {
  type: 'emails'
  /**
   * External error (e.g. server-side submit failure), rendered in the inline
   * banner below the field. Per-email rejection reasons are shown on the
   * invalid chips themselves, not here.
   */
  error?: React.ReactNode
}

/**
 * ARIA the field derives from its own state and renders elsewhere in the row —
 * the `hint`/`error` paragraph ids, plus `required`/`invalid` flags.
 */
export interface ChipModalFieldAria {
  'aria-required'?: boolean
  'aria-invalid'?: boolean
  'aria-describedby'?: string
}

/**
 * A custom field's {@link ChipModalFieldAria} plus `aria-labelledby`, the id of the field's
 * title: a custom control has no `id` for the label to point at, so it names itself from it.
 */
type ChipModalCustomFieldAria = ChipModalFieldAria & { 'aria-labelledby': string }

interface ChipModalCustomFieldProps extends ChipModalFieldBaseProps {
  type: 'custom'
  /**
   * Whether Enter in a nested plain single-line input should trigger the
   * footer's default primary action. Set `false` when the custom control owns
   * Enter, such as a search/filter or token editor.
   * @default true
   */
  submitOnEnter?: boolean
  /**
   * Arbitrary JSX, or a function receiving the field's {@link ChipModalFieldAria} and the
   * title's id as `aria-labelledby`.
   *
   * The owned control types wire this ARIA themselves, but a custom field can
   * hold anything — a bare input, or a wrapper several levels above one — so
   * the field cannot know which element should carry it. Use the function form
   * whenever the child renders a focusable control, or its `hint`/`error` text
   * is rendered but never announced.
   */
  children: React.ReactNode | ((aria: ChipModalCustomFieldAria) => React.ReactNode)
}

type ChipModalFieldProps<T extends string = string> =
  | ChipModalInputFieldProps
  | ChipModalEmailFieldProps
  | ChipModalTextareaFieldProps
  | ChipModalCopyFieldProps
  | ChipModalDropdownFieldProps<T>
  | ChipModalFileFieldProps
  | ChipModalEmailsFieldProps
  | ChipModalCustomFieldProps

/**
 * Declarative labeled field row. The `type` discriminator selects which
 * control renders, and the field owns all chrome internally — consumers
 * never pass `variant`, `className`, or `id` to the underlying control.
 *
 * Use `type='copy'` for view-only values — a read-only field at full opacity
 * with a trailing copy button, never a `disabled` (greyed) input. Use
 * `type='custom'` to wrap arbitrary JSX (e.g. an `InfoCard` for a
 * static permission list). For a multi-email chip-list input, prefer
 * `type='emails'` over a `type='custom'` `TagInput` wrapper — it internalizes
 * chip rendering, dedupe, format validation, paste, and Backspace handling.
 */
function ChipModalField<T extends string = string>(props: ChipModalFieldProps<T>) {
  const id = React.useId()
  const errorId = `${id}-error`
  const hintId = `${id}-hint`
  const labelId = `${id}-label`
  const { title, titleActions, required, error, hint, flush = false, className } = props
  const associatesLabel =
    props.type === 'input' ||
    props.type === 'email' ||
    props.type === 'textarea' ||
    props.type === 'copy' ||
    props.type === 'file' ||
    props.type === 'emails'
  const label = (
    <Label
      id={labelId}
      htmlFor={associatesLabel ? id : undefined}
      className='text-control font-medium'
      required={required}
    >
      {title}
    </Label>
  )

  return (
    <div
      className={cn('flex flex-col gap-2', flush ? 'px-0' : 'px-2', className)}
      data-chip-modal-enter-owner={
        props.type === 'custom' && props.submitOnEnter === false ? '' : undefined
      }
    >
      {titleActions ? (
        <div className='flex flex-wrap items-center justify-between gap-2'>
          {label}
          {titleActions}
        </div>
      ) : (
        label
      )}
      {renderChipModalControl(props, id, errorId, hintId, labelId)}
      {error && props.type !== 'emails' ? (
        <FieldError id={errorId}>{error}</FieldError>
      ) : hint ? (
        <p id={hintId} className='text-caption text-[var(--text-muted)]'>
          {hint}
        </p>
      ) : null}
    </div>
  )
}

ChipModalField.displayName = 'ChipModalField'

/**
 * Renders the appropriate control for a {@link ChipModalField} based on its
 * `type` discriminator. Each branch reads only the props valid for that type
 * (TypeScript narrows automatically inside the `switch`).
 */
function renderChipModalControl<T extends string>(
  props: ChipModalFieldProps<T>,
  id: string,
  errorId: string,
  hintId: string,
  labelId: string
): React.ReactNode {
  const aria = {
    'aria-required': props.required || undefined,
    'aria-invalid': Boolean(props.error) || undefined,
    'aria-describedby': props.error ? errorId : props.hint ? hintId : undefined,
  } as const

  switch (props.type) {
    case 'input':
    case 'email': {
      const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) =>
        handleSingleLineEnter(event, props)

      if (props.type === 'input' && props.inputType === 'password') {
        return (
          <ChipModalPasswordControl
            id={id}
            value={props.value}
            onChange={props.onChange}
            onKeyDown={onKeyDown}
            placeholder={props.placeholder}
            maxLength={props.maxLength}
            autoComplete={props.autoComplete}
            disabled={props.disabled}
            mono={props.mono}
            aria={aria}
          />
        )
      }

      return (
        <ChipInput
          id={id}
          type={props.type === 'email' ? 'email' : (props.inputType ?? 'text')}
          inputMode={props.type === 'input' ? props.inputMode : undefined}
          value={props.value}
          onChange={(event) => props.onChange(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={props.placeholder}
          maxLength={props.type === 'input' ? props.maxLength : undefined}
          autoComplete={props.autoComplete}
          disabled={props.disabled}
          inputClassName={props.type === 'input' && props.mono ? 'font-mono' : undefined}
          {...aria}
        />
      )
    }
    case 'textarea':
      return (
        <ChipTextarea
          id={id}
          value={props.value}
          onChange={(event) => props.onChange?.(event.target.value)}
          placeholder={props.placeholder}
          maxLength={props.maxLength}
          rows={props.rows}
          disabled={props.disabled}
          viewOnly={props.viewOnly}
          resizable={props.resizable}
          className={props.mono ? 'font-mono' : undefined}
          style={props.minHeight ? { minHeight: props.minHeight } : undefined}
          {...aria}
        />
      )
    case 'copy':
      return (
        <ChipCopyInput
          id={id}
          value={props.value}
          copyLabel={props.copyLabel}
          disabled={props.disabled}
          {...aria}
        />
      )
    case 'dropdown':
      return (
        <ChipDropdown
          value={props.value}
          onChange={props.onChange}
          options={props.options}
          placeholder={props.placeholder}
          align={props.align}
          disabled={props.disabled}
          fullWidth
          id={id}
          aria-labelledby={`${labelId} ${id}`}
          {...aria}
        />
      )
    case 'file':
      return <ChipModalFileControl {...props} id={id} {...aria} />
    case 'emails':
      return <ChipModalEmailsControl {...props} id={id} errorId={errorId} aria={aria} />
    case 'custom':
      return typeof props.children === 'function'
        ? props.children({ ...aria, 'aria-labelledby': labelId })
        : props.children
  }
}

/**
 * Enter handling shared by every single-line control: Enter fires the
 * {@link ChipModalFooter} primary action unless the field opted out via
 * `submitOnEnter={false}`.
 */
function handleSingleLineEnter(
  event: React.KeyboardEvent<HTMLInputElement>,
  props: ChipModalSingleLineEnterProps
) {
  if (!isPlainEnter(event)) return
  if (props.submitOnEnter === false) {
    event.preventDefault()
    event.stopPropagation()
    return
  }
  if (event.currentTarget.form) return
  const content = event.currentTarget.closest<HTMLElement>('[role="dialog"]')
  const action = content ? findFocusableAction(content, CHIP_MODAL_SUBMIT_ACTION_SELECTOR) : null
  if (action) {
    event.preventDefault()
    // Stop bubbling so a parent Enter handler (e.g. a modal body that also
    // submits) can't fire the same primary action a second time.
    event.stopPropagation()
    action.click()
  }
}

/**
 * Internal renderer for {@link ChipModalField} `type='input'` with
 * `inputType='password'` — the canonical secret treatment, matching the secrets
 * and SSO client-secret fields: the value is masked while the field is
 * unfocused, revealed while it is focused, and an eye toggle pins the reveal so
 * a typed secret can be proof-read without staying on screen.
 *
 * The native input stays `type='text'` and opens `readOnly`, dropping the
 * attribute on focus. Masking therefore comes from `-webkit-text-security`
 * (which is what makes the reveal instant), and the read-only-until-focus dance
 * is what stops a password manager autofilling the operator's own credentials
 * into a field that sets some other account's password.
 */
interface ChipModalPasswordControlProps {
  id: string
  value: string
  onChange: (value: string) => void
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void
  placeholder?: string
  maxLength?: number
  autoComplete?: string
  disabled?: boolean
  mono?: boolean
  /** ARIA the owning {@link ChipModalField} derives from its own state. */
  aria: ChipModalFieldAria
}

function ChipModalPasswordControl({
  id,
  value,
  onChange,
  onKeyDown,
  placeholder,
  maxLength,
  autoComplete,
  disabled,
  mono,
  aria,
}: ChipModalPasswordControlProps) {
  const [revealed, setRevealed] = React.useState(false)

  return (
    <ChipInput
      id={id}
      type='text'
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      placeholder={placeholder}
      maxLength={maxLength}
      autoComplete={autoComplete}
      autoCapitalize='none'
      autoCorrect='off'
      spellCheck={false}
      disabled={disabled}
      readOnly
      onFocus={(event) => {
        event.currentTarget.removeAttribute('readOnly')
        setRevealed(true)
      }}
      onBlurCapture={() => setRevealed(false)}
      inputClassName={cn(!revealed && '[-webkit-text-security:disc]', mono && 'font-mono')}
      endAdornment={
        // Only offer the reveal once there is something to reveal.
        value ? (
          <Button
            type='button'
            variant='quiet'
            size='icon-sm'
            disabled={disabled}
            disabledReason='Field is unavailable'
            // Keep focus on the input: letting the button take it would fire the
            // blur re-mask first, so the click would toggle back from `false`
            // and "Hide" would leave a focused password on screen.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setRevealed((current) => !current)}
            aria-label={revealed ? 'Hide password' : 'Show password'}
          >
            {revealed ? <EyeOff className='size-3.5' /> : <Eye className='size-3.5' />}
          </Button>
        ) : undefined
      }
      {...aria}
    />
  )
}

/**
 * Internal renderer for {@link ChipModalField} `type='emails'`. Delegates the
 * chip lifecycle to {@link ChipEmailsInput} and adds only the field-level
 * error banner — per-entry rejection reasons are shown on the chips
 * themselves, so this banner is reserved for the consumer's `error` (e.g. a
 * server-side submit failure).
 */
function ChipModalEmailsControl({
  value,
  onChange,
  validate,
  allowDomains,
  placeholder,
  placeholderWithTags,
  autoFocus,
  disabled,
  onDraftChange,
  error,
  errorId,
  id,
  aria,
}: ChipModalEmailsFieldProps & { id: string; errorId: string; aria: ChipModalFieldAria }) {
  return (
    <>
      <ChipEmailsInput
        id={id}
        value={value}
        onChange={onChange}
        validate={validate}
        allowDomains={allowDomains}
        placeholder={placeholder}
        placeholderWithTags={placeholderWithTags}
        autoFocus={autoFocus}
        disabled={disabled}
        onDraftChange={onDraftChange}
        {...aria}
      />
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </>
  )
}

/**
 * Internal renderer for {@link ChipModalField} `type='file'`. A dashed-border
 * drop zone on the field chrome (the `--surface-2` reading surface, the
 * `--border-control` edge, `rounded-lg`) so it stacks as a visual peer with
 * `input` / `textarea` fields — the dashed edge is the only thing marking it
 * as an upload target. Being a button, it shows the keyboard focus ring. Owns the click-to-browse proxy, drag-and-drop, and the
 * drag-active highlight; lifts the chosen files up via `onChange`. The native
 * input is reset after each pick so selecting the same file again still fires.
 */
function ChipModalFileControl({
  title,
  onChange,
  accept,
  multiple = false,
  label = 'Drop files here or click to browse',
  description,
  loading = false,
  disabled,
  id,
  'aria-required': ariaRequired,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedby,
}: ChipModalFileFieldProps & { id: string } & React.AriaAttributes) {
  const inputRef = React.useRef<HTMLInputElement>(null)
  const [isDragging, setIsDragging] = React.useState(false)
  const isInteractive = !disabled && !loading

  const emitFiles = React.useCallback(
    (files: FileList | null) => {
      if (!files || files.length === 0) return
      onChange(Array.from(files))
    },
    [onChange]
  )

  return (
    <button
      type='button'
      id={id}
      disabled={!isInteractive}
      aria-busy={loading || undefined}
      aria-required={ariaRequired}
      aria-invalid={ariaInvalid}
      aria-describedby={ariaDescribedby}
      onClick={() => inputRef.current?.click()}
      onDragEnter={(event) => {
        event.preventDefault()
        event.stopPropagation()
        if (isInteractive) setIsDragging(true)
      }}
      onDragOver={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
      onDragLeave={(event) => {
        event.preventDefault()
        event.stopPropagation()
        setIsDragging(false)
      }}
      onDrop={(event) => {
        event.preventDefault()
        event.stopPropagation()
        setIsDragging(false)
        if (isInteractive) emitFiles(event.dataTransfer.files)
      }}
      className={cn(
        'flex w-full min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg border border-dashed border-[var(--border-control)] bg-[var(--surface-2)] px-2 py-2.5 text-center transition-colors disabled:cursor-not-allowed disabled:opacity-40 hover-hover:bg-[var(--surface-hover)]',
        focusRingClass,
        isDragging && 'bg-[var(--surface-hover)]'
      )}
    >
      <input
        ref={inputRef}
        type='file'
        aria-label={typeof title === 'string' ? title : undefined}
        accept={accept}
        multiple={multiple}
        disabled={!isInteractive}
        className='hidden'
        onChange={(event) => {
          emitFiles(event.target.files)
          event.target.value = ''
        }}
      />
      {loading ? <Spinner /> : null}
      <OverflowText
        label={isDragging ? 'Drop files here' : label}
        focusTarget='nearest-interactive'
        className='max-w-full text-caption text-[var(--text-primary)]'
      />
      {description ? (
        <span className='text-caption text-[var(--text-muted)]'>{description}</span>
      ) : null}
    </button>
  )
}

/**
 * A single footer action button. Rendered internally as a {@link Chip} so every
 * modal footer stays visually identical — callers describe intent (label,
 * activation, optional variant), never JSX or chrome. A primary `onClick` that
 * returns the work's promise lets the footer own pending, close and failure
 * (see {@link ChipModalFooterAction}); otherwise encode pending state in the
 * `label` and `disabled` (e.g. `saving ? 'Saving…' : 'Save'`).
 */
interface ChipModalFooterActionBase {
  /** Button label. */
  label: React.ReactNode
  /** Optional content rendered before the label, such as a pending spinner. */
  leftAdornment?: React.ReactNode
  /** Disables the button. */
  disabled?: boolean
  /**
   * Explains why the action is unavailable — shown in a tooltip on hover/focus
   * while `disabled` is true. Ignored when the action is enabled.
   */
  disabledReason?: string
  /**
   * Chip variant, restricted to the footer-appropriate options so a
   * footer can never drift from the design system.
   * @default 'primary' for `primaryAction`, the bare default chip for `secondaryActions`
   */
  variant?: Extract<ChipProps['variant'], 'primary' | 'destructive'>
  /**
   * Marks a destructive action that is not the dialog's confirm (Delete, Undeploy): quiet at
   * rest, red on hover, as {@link ChipProps.destructiveHover}. Honored on `secondaryActions`
   * and `primaryAdjacentAction`.
   */
  destructiveHover?: boolean
}

/** A footer action activated either directly or through an associated native form. */
export type ChipModalFooterAction = ChipModalFooterActionBase &
  (
    | {
        type?: 'button'
        /**
         * On `primaryAction`, return the work's promise (`() => mutation.mutateAsync(…)`) and the
         * footer owns the rest, as {@link ChipConfirmModal} does: pending (both buttons and every
         * dismiss path locked, `pendingLabel` shown) until it settles, the modal closed through its
         * `onOpenChange(false)` on resolve, and on reject the error shown above the buttons.
         */
        onClick: () => unknown
        /** Label while a returned promise runs (e.g. `'Saving…'`). Falls back to `label`. */
        pendingLabel?: React.ReactNode
        /** The error shown when the promise rejects with no message written for people. */
        errorFallback?: string
        form?: never
      }
    | { type: 'submit'; form: string; onClick?: never; pendingLabel?: never; errorFallback?: never }
  )

/**
 * Escape hatch for the left-docked footer cluster: renders the given node in
 * place of a declarative action Chip. Reserve it for chip-chrome controls
 * (`ChipDatePicker`, `ChipTimePicker`, `ChipDropdown`, ...) so the footer
 * stays visually canonical — the cluster's `gap-2` alone sets the rhythm, as
 * it does for the footer's own Chips, so the control must carry no outer
 * margin. The primary action stays declarative by design; only
 * `secondaryActions` accepts custom controls.
 */
interface ChipModalFooterCustomAction {
  /** Chip-chrome control rendered verbatim in the slot. */
  custom: React.ReactNode
}

/** One entry of the footer's left-docked `secondaryActions` cluster. */
type ChipModalFooterSlotAction = ChipModalFooterAction | ChipModalFooterCustomAction

type ChipModalFooterDefaultAction = 'primary' | 'dismiss' | 'none'

interface ChipModalFooterCommonProps {
  /** Label for the dismiss action, such as Cancel, Later, or Stay. */
  cancelLabel?: React.ReactNode
  /**
   * Disables the Cancel button. Set this while a primary/secondary action is
   * in flight (e.g. an async delete or save) so the user cannot dismiss the
   * modal and assume the operation was aborted while the mutation keeps running.
   *
   * This covers the Cancel button only. For an in-flight operation reach for
   * {@link ChipModalProps.dismissDisabled} instead, which also blocks Escape,
   * outside-click and the header's X.
   * @default false
   */
  cancelDisabled?: boolean
  /**
   * Declares the modal's keyboard default. A visible text field still receives
   * initial focus; pressing Enter there triggers `primary` only when this value
   * is `'primary'`. Without a text field, the corresponding real button gets
   * focus and therefore owns Enter natively. Use `'dismiss'` or `'none'` when
   * submission should require an explicit click.
   * @default 'primary'
   */
  defaultAction?: ChipModalFooterDefaultAction
  /**
   * An action rendered immediately to the LEFT of the {@link primaryAction},
   * inside the right-anchored cluster (after the structural Cancel). Use for the
   * trailing half of a paired control that reads as ONE unit with the primary —
   * canonically a wizard's `Back` sitting beside `Next`, or a "skip ahead"
   * shortcut beside the primary — where docking it to the far-left
   * {@link secondaryActions} slot would visually divorce it from the primary it
   * pairs with. Rendered as a bare {@link Chip} (same chrome as Cancel) so the
   * filled primary stays the sole emphasized control; accepts a
   * {@link ChipModalFooterCustomAction} for chip-chrome controls.
   */
  primaryAdjacentAction?: ChipModalFooterSlotAction
  /**
   * Auxiliary actions docked to the far-left, opposite the Cancel/primary
   * cluster, rendered in order on the cluster's `gap-2` rhythm — e.g. Delete
   * in an edit flow, a wizard's "skip ahead" shortcut, or chip-chrome controls
   * (a date + time picker pair in a scheduling footer) via
   * {@link ChipModalFooterCustomAction}. Like a `Resource` header's actions,
   * each entry is a constrained {@link ChipModalFooterSlotAction} — consumers
   * describe intent, never chrome.
   */
  secondaryActions?: ChipModalFooterSlotAction[]
  /** Non-interactive status or metadata docked to the far-left of the footer. */
  leadingContent?: React.ReactNode
}

type ChipModalFooterCancelProps =
  | {
      /** Dismiss handler for the structural Cancel button. */
      onCancel: () => void
      /** Suppresses Cancel when another dismissal affordance already exists. */
      hideCancel?: boolean
    }
  | {
      /** A hidden Cancel button has no inert callback to configure. */
      onCancel?: never
      hideCancel: true
    }

type ChipModalFooterProps = ChipModalFooterCommonProps &
  ChipModalFooterCancelProps &
  (
    | {
        /** Primary action, anchored bottom-right (e.g. Save, Create, Delete). */
        primaryAction: ChipModalFooterAction
      }
    | {
        /** A footer without a primary action must explicitly decline primary submission. */
        primaryAction?: undefined
        defaultAction: Exclude<ChipModalFooterDefaultAction, 'primary'>
      }
  )

/**
 * `Couldn't <action>` with the action's first letter lower-cased, unless it starts an acronym
 * (`SSO`): the fallback for a failure with no detail.
 */
function couldNot(action: string): string {
  const second = action.charAt(1)
  const startsAcronym = second !== second.toLowerCase()
  return `Couldn't ${startsAcronym ? action : `${action.charAt(0).toLowerCase()}${action.slice(1)}`}`
}

/**
 * Runs a footer's confirming work. A returned promise keeps the action pending and locks the
 * modal's dismiss paths until it settles, closes the modal on resolve, and on reject leaves it
 * open with the error (`fallback` when the failure has no message written for people) until the
 * person changes a value in the modal or submits again: typing in one of its own fields (a native
 * `input` event whose target is inside the modal's surface, so not in a nested dialog or a
 * portalled menu's search box), or picking a value in an emcn `Checkbox`, `Switch`,
 * `ChipDropdown` or `Combobox` that renders inside it. Work that settles after the modal closed or
 * reopened is ignored. A sync handler leaves all of that to the caller. Outside a {@link ChipModal} a promise
 * drives only pending and the error.
 */
function useModalOwnedAction() {
  const control = React.useContext(ChipModalControlContext)
  const [running, setRunning] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  if (control && !control.open && (error !== null || running)) {
    setError(null)
    setRunning(false)
  }
  React.useEffect(() => control?.subscribeToEdits(() => setError(null)), [control])

  const run = (onClick: () => unknown, fallback: string) => {
    if (running) return
    setError(null)
    const result = onClick()
    if (!(result instanceof Promise)) return
    const started = control?.session.current
    const current = () => started === control?.session.current
    setRunning(true)
    control?.setBusy(true)
    result.then(
      () => {
        if (!current()) return
        setRunning(false)
        control?.setBusy(false)
        control?.close()
      },
      (failure: unknown) => {
        if (!current()) return
        setRunning(false)
        control?.setBusy(false)
        setError(getConfirmErrorMessage(failure, fallback))
      }
    )
  }

  return { run, running, error }
}

/**
 * Shared footer chrome — the inset separator plus the `--surface-popup` bar
 * with the standard gutter. Single source of truth so {@link ChipModalFooter}
 * and {@link ChipConfirmModal} render an identical footer surface. `leftSlot`
 * docks to the far-left (opposite the right-anchored button cluster); when
 * omitted the cluster is right-justified.
 */
function ChipModalFooterShell({
  defaultAction,
  leftSlot,
  error,
  children,
}: {
  defaultAction: ChipModalFooterDefaultAction | ChipConfirmDefaultAction
  leftSlot?: React.ReactNode
  /** Why the primary action's work failed, above the buttons. */
  error?: string | null
  children: React.ReactNode
}) {
  return (
    <div className='flex flex-col' data-chip-modal-default-policy={defaultAction}>
      <ChipModalError className='mt-0 px-6 pb-3'>{error}</ChipModalError>
      <div
        className={cn(
          'flex items-center gap-x-2 gap-y-1.5 bg-[var(--surface-popup)] px-6 pb-6',
          leftSlot ? 'justify-between' : 'justify-end'
        )}
      >
        {leftSlot ?? null}
        <div className='flex shrink-0 gap-2'>{children}</div>
      </div>
    </div>
  )
}

/**
 * Renders a left-cluster footer slot: a declarative
 * {@link ChipModalFooterAction} as the canonical {@link Chip}, or a
 * {@link ChipModalFooterCustomAction}'s control verbatim. `leadsFooter` marks the
 * footer's first control: a bare chip there puts its label on the dialog's 24px
 * inset with the header and fields (`edge='start'`); a filled one keeps its box there.
 * A `custom` control is rendered as given, so a bare one leading the footer sets its
 * own `edge='start'`.
 */
function renderFooterSlotAction(
  action: ChipModalFooterSlotAction,
  leadsFooter = false
): React.ReactNode {
  if ('custom' in action) return action.custom
  return (
    <Chip
      edge={leadsFooter && action.variant === undefined ? 'start' : undefined}
      type={action.type ?? 'button'}
      form={action.type === 'submit' ? action.form : undefined}
      variant={action.variant}
      destructiveHover={action.destructiveHover}
      size='md'
      leftAdornment={action.leftAdornment}
      onClick={action.type === 'submit' ? undefined : action.onClick}
      disabled={action.disabled}
      disabledReason={action.disabledReason}
    >
      {action.label}
    </Chip>
  )
}

/**
 * Footer row with a fixed, declarative shape: an optional far-left
 * status/action cluster, then Cancel and the right-anchored `primaryAction`
 * when those decisions exist. Buttons are described via
 * {@link ChipModalFooterAction} and rendered as {@link Chip}s, so no footer
 * can drift from the canonical layout; the secondary entries additionally
 * accept a chip-chrome control via {@link ChipModalFooterCustomAction}.
 */
function ChipModalFooter({
  cancelLabel = 'Cancel',
  onCancel,
  cancelDisabled,
  hideCancel = false,
  defaultAction = 'primary',
  primaryAction,
  primaryAdjacentAction,
  secondaryActions,
  leadingContent,
}: ChipModalFooterProps) {
  const dismissDisabled = useModalDismissDisabled()
  const { run, running, error } = useModalOwnedAction()

  const runPrimary = () => {
    if (!primaryAction || primaryAction.type === 'submit') return
    const label = typeof primaryAction.label === 'string' ? primaryAction.label : 'save'
    run(primaryAction.onClick, primaryAction.errorFallback ?? couldNot(label))
  }

  const primaryChip = primaryAction ? (
    <Chip
      type={primaryAction.type ?? 'button'}
      form={primaryAction.type === 'submit' ? primaryAction.form : undefined}
      variant={primaryAction.variant ?? 'primary'}
      leftAdornment={primaryAction.leftAdornment}
      onClick={primaryAction.type === 'submit' ? undefined : runPrimary}
      disabled={primaryAction.disabled || running}
      disabledReason={running ? undefined : primaryAction.disabledReason}
      className={MODAL_PRIMARY_CLASS}
      data-chip-modal-submit-action={defaultAction === 'primary' ? '' : undefined}
      data-chip-modal-default-action={defaultAction === 'primary' ? '' : undefined}
    >
      {running ? (primaryAction.pendingLabel ?? primaryAction.label) : primaryAction.label}
    </Chip>
  ) : null

  return (
    <ChipModalFooterShell
      defaultAction={defaultAction}
      error={error}
      leftSlot={
        leadingContent != null || (secondaryActions && secondaryActions.length > 0) ? (
          <div className='flex min-w-0 flex-wrap items-center gap-2'>
            {leadingContent}
            {secondaryActions?.map((action, index) => (
              <React.Fragment key={index}>
                {renderFooterSlotAction(action, leadingContent == null && index === 0)}
              </React.Fragment>
            ))}
          </div>
        ) : undefined
      }
    >
      {hideCancel ? null : (
        <Chip
          size='md'
          onClick={onCancel}
          disabled={cancelDisabled || dismissDisabled}
          disabledReason={BUSY_DISABLED_REASON}
          data-chip-modal-dismiss-action=''
          data-chip-modal-default-action={defaultAction === 'dismiss' ? '' : undefined}
        >
          {cancelLabel}
        </Chip>
      )}
      {primaryAdjacentAction ? renderFooterSlotAction(primaryAdjacentAction) : null}
      {primaryChip}
    </ChipModalFooterShell>
  )
}

ChipModalFooter.displayName = 'ChipModalFooter'

/**
 * The confirming action of a {@link ChipConfirmModal}. Unlike a
 * {@link ChipModalFooterAction}, pending state is first-class: while the
 * action runs the primitive disables BOTH buttons, locks every dismiss path,
 * and swaps in `pendingLabel`.
 */
interface ChipConfirmAction {
  /** Resting button label (e.g. `'Delete'`). */
  label: string
  /**
   * Invoked when the user confirms. Return the work's promise
   * (`() => mutation.mutateAsync(…)`) and the modal owns the rest: it is
   * pending until the promise settles, closes through `onOpenChange(false)` on
   * resolve, and on reject stays open with the error shown inline. A sync
   * handler leaves pending and closing to the caller.
   */
  onClick: () => unknown
  /**
   * Chip variant. Confirmations are usually destructive, so this defaults to
   * `'destructive'`; use `'primary'` for a non-destructive confirm (e.g.
   * "Promote to live").
   * @default 'destructive'
   */
  variant?: Extract<ChipProps['variant'], 'primary' | 'destructive'>
  /**
   * Marks the action in-flight for a sync `onClick` whose work the caller
   * tracks. A returned promise sets this on its own.
   */
  pending?: boolean
  /** Label shown while pending (e.g. `'Deleting…'`). Falls back to `label`. */
  pendingLabel?: string
  /** Additional disable condition independent of `pending` (e.g. an unmet "type to confirm"). */
  disabled?: boolean
  /**
   * Explains why the confirm is unavailable — shown in a tooltip on hover/focus
   * while `disabled` is true, so a blocked confirmation states its own remedy
   * instead of looking inert. Ignored while the action is enabled or `pending`.
   */
  disabledReason?: string
}

/**
 * One run of confirmation copy in a {@link ChipConfirmModalProps.text} array.
 *
 * - A plain string renders in the base style.
 * - `bold` emphasizes the run — use for the name of the thing being acted on.
 * - Falsy entries (`false` / `null` / `undefined`) are skipped, so runs can be
 *   included conditionally, mirroring `cn()`.
 *
 * Segments concatenate VERBATIM — nothing is inserted between them — so spaces
 * live inside the strings (`'Deleting '`) and punctuation can sit flush
 * against an emphasized name (`{ text: name, bold: true }, '?'`).
 */
type ChipConfirmTextSegment =
  | string
  | {
      /**
       * Run copy. Must be a string — give interpolations a fallback
       * (`target?.name ?? 'this key'`) rather than rendering a hole.
       */
      text: string
      /** Emphasizes the run (a `font-medium` `<strong>`). */
      bold?: boolean
    }
  | false
  | null
  | undefined

/**
 * Confirmation copy for {@link ChipConfirmModal}: a plain string for
 * single-style sentences, or an ordered run of {@link ChipConfirmTextSegment}s
 * when parts need emphasis.
 */
type ChipConfirmText = string | readonly ChipConfirmTextSegment[]

type ChipConfirmDefaultAction = 'confirm' | 'dismiss' | 'none'

/** True when `text` resolves to at least one non-empty run. */
function hasChipConfirmText(text: ChipConfirmText | undefined): text is ChipConfirmText {
  if (text === undefined) return false
  if (typeof text === 'string') return text.length > 0
  return text.some((segment) => {
    if (!segment) return false
    return typeof segment === 'string' ? segment.length > 0 : segment.text.length > 0
  })
}

/** Renders confirmation copy runs; per-run chrome is fixed by the segment flags. */
function renderChipConfirmText(text: ChipConfirmText): React.ReactNode {
  if (typeof text === 'string') return text
  return text.map((segment, index) => {
    if (!segment) return null
    if (typeof segment === 'string') {
      return <React.Fragment key={index}>{segment}</React.Fragment>
    }
    if (segment.bold) {
      return (
        <strong key={index} className='font-medium'>
          {segment.text}
        </strong>
      )
    }
    return <React.Fragment key={index}>{segment.text}</React.Fragment>
  })
}

interface ChipConfirmModalProps {
  /** Controlled open state. */
  open: boolean
  /**
   * Open-state change handler and the SINGLE dismiss path — the header close
   * (X), the dismiss button, Escape, and overlay click all route through
   * `onOpenChange(false)`. Put any teardown (clearing the targeted row, etc.)
   * here so no dismiss path can skip it.
   */
  onOpenChange: (open: boolean) => void
  /** Title rendered in the header. */
  title: React.ReactNode
  /**
   * Confirmation copy. A plain string, or a segment array when parts of the
   * sentence need emphasis (`bold`).
   * Rendered in `--text-primary` at `text-sm`; the modal owns all chrome —
   * there is no className passthrough.
   *
   * Segments concatenate verbatim (no separators): keep spaces inside the
   * strings, and use a bare `' '` segment only between two adjacent styled
   * runs. Falsy segments are skipped for conditional copy.
   */
  text?: ChipConfirmText
  /**
   * Extra body content below `text` — e.g. a "type the name to confirm"
   * {@link ChipModalField}. Most confirmations omit this.
   */
  children?: React.ReactNode
  /** The confirming action (Delete / Discard / Remove …). */
  confirm: ChipConfirmAction
  /**
   * Declares the confirmation's keyboard default independently from button
   * color. Confirmations fail safe to `'dismiss'`; audited reversible or
   * non-destructive flows may opt into `'confirm'`, while severe guarded flows
   * can use `'none'` to require an explicit final click.
   * @default 'dismiss'
   */
  defaultAction?: ChipConfirmDefaultAction
  /**
   * Label for the dismiss button. In a confirmation the dismiss button is a
   * named decision. Defaults to `'Cancel'`; pass `'Keep editing'` for unsaved-changes.
   * @default 'Cancel'
   */
  dismissLabel?: string
  /**
   * Panel width. Confirmations are compact, so defaults to `'sm'`.
   * @default 'sm'
   */
  size?: ChipModalProps['size']
  /** Screen-reader title; defaults to the string form of `title` when omitted. */
  srTitle?: string
}

/** The confirm chip; a disabled confirm states its reason through `disabledReason`. */
function renderChipConfirmButton(
  confirm: ChipConfirmAction,
  confirmLabel: string,
  defaultAction: ChipConfirmDefaultAction,
  pending: boolean,
  onConfirm: () => void
) {
  return (
    <Chip
      variant={confirm.variant ?? 'destructive'}
      onClick={onConfirm}
      disabled={Boolean(confirm.disabled || pending)}
      disabledReason={pending ? undefined : confirm.disabledReason}
      className={MODAL_PRIMARY_CLASS}
      data-chip-modal-submit-action={defaultAction === 'confirm' ? '' : undefined}
      data-chip-modal-default-action={defaultAction === 'confirm' ? '' : undefined}
    >
      {confirmLabel}
    </Chip>
  )
}

interface ChipConfirmModalFooterProps {
  confirm: ChipConfirmAction
  defaultAction: ChipConfirmDefaultAction
  dismiss: () => void
  dismissLabel: string
  /** The failure message when the work's error has none written for people. */
  errorFallback: string
}

/** Rendered inside the confirm's {@link ChipModal}, so it owns the confirm's returned promise. */
function ChipConfirmModalFooter({
  confirm,
  defaultAction,
  dismiss,
  dismissLabel,
  errorFallback,
}: ChipConfirmModalFooterProps) {
  const { run, running, error } = useModalOwnedAction()
  const pending = running || Boolean(confirm.pending)
  const confirmLabel = pending ? (confirm.pendingLabel ?? confirm.label) : confirm.label
  const onConfirm = () => {
    if (!pending) run(confirm.onClick, errorFallback)
  }
  return (
    <ChipModalFooterShell defaultAction={defaultAction} error={error}>
      <Chip
        size='md'
        onClick={dismiss}
        disabled={pending}
        disabledReason={BUSY_DISABLED_REASON}
        data-chip-modal-dismiss-action=''
        data-chip-modal-default-action={defaultAction === 'dismiss' ? '' : undefined}
      >
        {dismissLabel}
      </Chip>
      {renderChipConfirmButton(confirm, confirmLabel, defaultAction, pending, onConfirm)}
    </ChipModalFooterShell>
  )
}

/**
 * The message for a rejected confirm: the message a 4xx response body carries
 * (a name already taken, a limit reached) or a client-side error raised on
 * purpose, and `fallback` otherwise: a server fault, a dropped connection, a
 * response with no message, or a request body that failed its schema (an error
 * with an `issues` array, such as a `ZodError`, whose message is the issues as
 * JSON), whose text is not written for people.
 */
function getConfirmErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error) || error instanceof TypeError) return fallback
  if ('issues' in error && Array.isArray(error.issues)) return fallback
  if (!('status' in error) || typeof error.status !== 'number') return error.message || fallback
  if (error.status < 400 || error.status >= 500 || !('body' in error)) return fallback
  return readErrorBodyMessage(error.body) ?? fallback
}

function readErrorBodyMessage(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const message =
    ('message' in body ? body.message : undefined) ?? ('error' in body ? body.error : undefined)
  return typeof message === 'string' && message.length > 0 ? message : undefined
}

/**
 * Compact "are you sure?" confirmation dialog. Models the confirmation button
 * grammar directly — a named dismiss decision plus a (usually destructive)
 * confirm — instead of bending the form footer's structural Cancel to fit.
 *
 * The primitive owns the safety rails that every hand-rolled confirm modal had
 * to remember: a single dismiss path shared by the header X / dismiss button /
 * Escape (so teardown can't desync), disabling dismiss while the confirm is
 * in flight, and — when `confirm.onClick` returns a promise — pending, close on
 * success, and the error inline on failure. Drop richer body content (a "type
 * to confirm" field) in as `children`.
 *
 * @example
 * ```tsx
 * <ChipConfirmModal
 *   open={open}
 *   onOpenChange={(next) => { if (!next) setTarget(null); setOpen(next) }}
 *   title='Delete API key'
 *   text={[
 *     { text: target?.name ?? 'This key', bold: true },
 *     ' stops working at once. This cannot be undone',
 *   ]}
 *   confirm={{ label: 'Delete', onClick: () => deleteKey.mutateAsync(target.id), pendingLabel: 'Deleting…' }}
 * />
 * ```
 */
function ChipConfirmModal({
  open,
  onOpenChange,
  title,
  text,
  children,
  confirm,
  defaultAction = 'dismiss',
  dismissLabel = 'Cancel',
  size = 'sm',
  srTitle,
}: ChipConfirmModalProps) {
  const dismiss = () => onOpenChange(false)
  const descriptionId = React.useId()
  const hasText = hasChipConfirmText(text)

  return (
    <ChipModal
      open={open}
      onOpenChange={onOpenChange}
      size={size}
      srTitle={srTitle ?? (typeof title === 'string' ? title : 'Confirm')}
      dismissDisabled={Boolean(confirm.pending)}
      aria-describedby={hasText ? descriptionId : undefined}
    >
      <ChipModalHeader
        onClose={dismiss}
        wrapTitle
        className='pb-6'
        description={
          hasText ? (
            <ChipModalDescription id={descriptionId}>
              {renderChipConfirmText(text)}
            </ChipModalDescription>
          ) : null
        }
      >
        {title}
      </ChipModalHeader>
      {children ? <ChipModalBody className='pt-0 empty:hidden'>{children}</ChipModalBody> : null}
      <ChipConfirmModalFooter
        confirm={confirm}
        defaultAction={defaultAction}
        dismiss={dismiss}
        dismissLabel={dismissLabel}
        errorFallback={couldNot(typeof title === 'string' ? title : confirm.label)}
      />
    </ChipModal>
  )
}

ChipConfirmModal.displayName = 'ChipConfirmModal'

interface ChipModalErrorProps extends React.HTMLAttributes<HTMLParagraphElement> {
  /** Error message. When falsy the component renders nothing. */
  children?: React.ReactNode
}

/**
 * Standalone error slot for submit-time errors that don't belong to a specific
 * {@link ChipModalField}. Use inside `<ChipModalBody>` after the fields. Returns
 * `null` when `children` is empty so callers can render unconditionally:
 *
 * @example
 * ```tsx
 * <ChipModalBody>
 *   <ChipModalField type='input' title='Name' value={name} onChange={setName} />
 *   <ChipModalError>{submitError}</ChipModalError>
 * </ChipModalBody>
 * ```
 */
const ChipModalError = React.forwardRef<HTMLParagraphElement, ChipModalErrorProps>(
  ({ className, ...props }, ref) => (
    <FieldError ref={ref} className={cn('mt-1 px-2', className)} {...props} />
  )
)

ChipModalError.displayName = 'ChipModalError'

export {
  ChipConfirmModal,
  ChipModal,
  ChipModalBody,
  ChipModalTabs,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
}
