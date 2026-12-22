'use client'

import { type ComponentProps, type ReactNode, useState } from 'react'
import { getErrorMessage } from '@sim/utils/errors'
import { Button } from '#emcn/components/button/button'
import styles from '#emcn/components/dialog/dialog.module.css'
import { DialogBody, DialogFooter } from '#emcn/components/dialog/parts'
import { DialogPopup } from '#emcn/components/dialog/popup'
import type { IconName } from '#emcn/components/icon/icon'
import { useScrollEdges } from '#emcn/components/scroll-area/use-scroll-edges'

interface DialogStep {
  title?: string
  continueDisabled?: boolean
  description?: string
  content: ReactNode
}

/**
 * A synchronous confirm closes the dialog in the same update. A returned promise holds it open as
 * pending, closes it on success, and on rejection keeps the draft and shows the error's message.
 * Returning or resolving `false` keeps it open: the confirm reached the dialog's next stage, not its end.
 * A confirm that starts work returns that work's promise, even when it resolves `false`: the promise
 * is the only signal that holds the dialog from the input that started the work.
 */
type ConfirmHandler<Args extends unknown[]> = (...args: Args) => unknown

interface DialogActions {
  title: string
  /** A mark before the title, such as the logo of the integration the dialog sets up. */
  leading?: ReactNode
  /** Absent for a dialog whose rows act on their own, which only closes. */
  confirmLabel?: string
  confirmDisabled?: boolean
  footerStartAction?: ComponentProps<typeof DialogFooter>['footerStartAction']
  onConfirm?: ConfirmHandler<[values: FormData]>
  /** Names the dialog more specifically than its visible title. */
  accessibleName?: string
  /**
   * Work the caller is tracking. Nothing dismisses, confirms or steps back until it ends. This flag
   * arrives after the input that started the work (a mutation's `isPending` comes on a timer, and
   * the browser runs the next key press first), so it never covers the start: see `ConfirmHandler`.
   */
  pending?: boolean
  /**
   * Whether Enter in a text field confirms. Off unless set for a destructive, confirming or
   * multi-step dialog. A search field or picker never confirms on Enter.
   */
  submitOnEnter?: boolean
}
type DialogTrigger =
  | { triggerLabel: string; triggerIcon?: IconName; open?: never; onOpenChange?: never }
  | {
      open: boolean
      onOpenChange: (open: boolean) => void
      triggerLabel?: never
      triggerIcon?: never
    }

type StepsDialog = Omit<DialogActions, 'onConfirm'> &
  DialogTrigger & {
    onConfirm?: ConfirmHandler<[]>
    steps: readonly [DialogStep, ...DialogStep[]]
    variant?: never
    children?: never
    description?: never
    destructive?: never
    cancelLabel?: never
    onBack?: never
  }

type DialogFrameProps = DialogActions & {
  triggerLabel?: string
  triggerIcon?: IconName
  open?: boolean
  onOpenChange?: (open: boolean) => void
  steps: StepsDialog['steps']
  destructive?: boolean
  presentation?: FormDialog['variant']
  cancelLabel?: string
  onBack?: () => void
}

function DialogFrame({
  triggerLabel,
  triggerIcon,
  title,
  leading,
  confirmLabel,
  confirmDisabled,
  footerStartAction,
  steps,
  destructive,
  presentation = 'form',
  cancelLabel,
  onBack,
  onConfirm,
  accessibleName,
  pending: trackedPending,
  submitOnEnter,
  open: controlled,
  onOpenChange,
}: DialogFrameProps) {
  const [internal, setInternal] = useState(false)
  const [index, setIndex] = useState(0)
  const [confirming, setConfirming] = useState(false)
  const pending = confirming || Boolean(trackedPending)
  const [error, setError] = useState<string | null>(null)
  /** A step back within one step still moves focus, so a repeated Enter cannot reach Cancel. */
  const [backs, setBacks] = useState(0)
  const content = useScrollEdges<HTMLDivElement>()
  const open = controlled ?? internal
  const step = steps[index]
  const last = index === steps.length - 1
  const disabled = pending || Boolean(step.continueDisabled) || (last && confirmDisabled)

  if (!open && error) setError(null)

  function close() {
    setIndex(0)
    if (onOpenChange) onOpenChange(false)
    else setInternal(false)
  }

  async function confirm(values: FormData) {
    setError(null)
    try {
      const result = onConfirm?.(values)
      if (result instanceof Promise) {
        setConfirming(true)
        if ((await result) === false) return
      } else if (result === false) return
      close()
    } catch (failure) {
      setError(getErrorMessage(failure, 'Something went wrong. Please try again.'))
    } finally {
      setConfirming(false)
    }
  }

  // The work is already underway and its outcome belongs here, so nothing dismisses it mid-flight.
  function dismiss() {
    if (!pending) close()
  }
  return (
    <>
      {triggerLabel && (
        <Button variant='outline' iconRight={triggerIcon} onClick={() => setInternal(true)}>
          {triggerLabel}
        </Button>
      )}
      <DialogPopup
        open={open}
        title={step.title ?? title}
        leading={leading}
        accessibleName={accessibleName}
        description={step.description}
        step={index + backs}
        presentation={presentation}
        busy={pending}
        submitOnEnter={
          submitOnEnter ?? (presentation === 'form' && !destructive && steps.length === 1)
        }
        onClose={dismiss}
        onSubmit={(event) => {
          event.preventDefault()
          if (disabled) return
          if (!last) {
            setIndex(index + 1)
            return
          }
          void confirm(new FormData(event.currentTarget))
        }}
      >
        <div ref={content} className={styles.modalContent}>
          {steps.map((entry, i) => (
            <DialogBody
              key={i}
              inactive={i !== index}
              onInput={() => setError(null)}
              label={entry.description || entry.title || title}
            >
              {entry.content}
            </DialogBody>
          ))}
        </div>
        {error && (
          <p className={styles.error} role='alert'>
            {error}
          </p>
        )}
        <DialogFooter
          footerStartAction={footerStartAction}
          confirmLabel={last ? confirmLabel : 'Continue'}
          onPrevious={() => {
            setError(null)
            if (index > 0) setIndex(index - 1)
            else if (onBack) {
              onBack()
              setBacks(backs + 1)
            } else dismiss()
          }}
          cancelLabel={index > 0 || onBack ? 'Back' : cancelLabel}
          disabled={disabled}
          cancelDisabled={pending}
          destructive={destructive}
          progress={steps.length > 1 ? `Step ${index + 1} of ${steps.length}` : undefined}
        />
      </DialogPopup>
    </>
  )
}

type FormDialog = DialogActions &
  DialogTrigger & {
    variant?: 'form' | 'confirm' | 'feedback'
    children?: ReactNode
    description?: string
    destructive?: boolean
    /** Names the quiet footer action, "Cancel" by default. */
    cancelLabel?: string
    /** Turns the quiet footer action into Back, within the dialog. Close still closes. */
    onBack?: () => void
    steps?: never
  }

/**
 * Base UI's Dialog, on the native `<dialog>`: a form, confirm or feedback dialog around `children`,
 * or a sequence of `steps` that ends in one confirm.
 */
export function Dialog({
  triggerLabel,
  triggerIcon,
  open,
  onOpenChange,
  title,
  leading,
  confirmLabel,
  confirmDisabled,
  footerStartAction,
  onConfirm,
  children,
  steps,
  variant = 'form',
  description,
  destructive,
  cancelLabel,
  onBack,
  accessibleName,
  pending,
  submitOnEnter,
}: FormDialog | StepsDialog) {
  return (
    <DialogFrame
      triggerLabel={triggerLabel}
      triggerIcon={triggerIcon}
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      leading={leading}
      confirmLabel={confirmLabel}
      confirmDisabled={confirmDisabled}
      footerStartAction={footerStartAction}
      onConfirm={onConfirm}
      steps={steps ?? [{ description, content: children }]}
      destructive={destructive}
      presentation={variant}
      cancelLabel={cancelLabel}
      onBack={onBack}
      accessibleName={accessibleName}
      pending={pending}
      submitOnEnter={submitOnEnter}
    />
  )
}
